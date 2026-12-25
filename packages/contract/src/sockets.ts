import { z } from 'zod';
import type { WebSocketDefinition } from './route';
import { sessionRequestSchema } from './routes/agentSessions';

// The WebSockets of the hub (`/ws?mode=...`) besides the events stream (events.ts), and the one of an agent. The token is a
// query parameter. Where a direction has no schema it carries raw text or bytes, not JSON messages of the hub's own.

const executionLog = z.object({
  id: z.number(),
  taskId: z.number().nullable(),
  unitId: z.number(),
  type: z.enum(['llm_request', 'llm_response', 'command', 'output', 'status_change', 'user_comment']),
  content: z.string(),
  createdAt: z.string(),
});

/** A log as it is written, before it has an id: `content` is what was logged, not yet text. */
const liveLog = executionLog.omit({ id: true }).extend({ content: z.unknown() });

export const taskLogMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('init'), logs: z.array(executionLog) }),
  z.object({ type: z.literal('log'), log: liveLog }),
]);

export const terminalControlSchema = z.object({ type: z.literal('resize'), cols: z.number().int().min(1).max(65535), rows: z.number().int().min(1).max(65535) });

export const terminalErrorSchema = z.object({ type: z.literal('error'), message: z.string() });

/** Refusals sent before a socket is served (an unknown server, a missing parameter). */
const refusalSchema = z.object({ error: z.string() });

const mouse = z.object({
  type: z.literal('mouse'), kind: z.enum(['mousePressed', 'mouseReleased', 'mouseMoved', 'mouseWheel']), x: z.number(), y: z.number(),
  button: z.enum(['left', 'right', 'middle']).optional(), deltaX: z.number().optional(), deltaY: z.number().optional(),
});
const simple = <T extends string>(type: T) => z.object({ type: z.literal(type) });

export const browserClientMessageSchema = z.union([
  mouse,
  z.object({ type: z.literal('key'), kind: z.enum(['keyDown', 'keyUp']), key: z.string(), code: z.string(), keyCode: z.number(), text: z.string().optional() }),
  z.object({ type: z.literal('insertText'), text: z.string() }),
  z.object({ type: z.literal('composition'), text: z.string(), selectionStart: z.number(), selectionEnd: z.number() }),
  z.object({ type: z.literal('navigate'), url: z.string() }),
  simple('back'),
  simple('forward'),
  simple('reload'),
  simple('stopLoading'),
  z.object({ type: z.literal('resize'), width: z.number(), height: z.number() }),
  z.object({ type: z.literal('queryEditable'), requestId: z.number() }),
  simple('copySelection'),
  z.object({ type: z.literal('openTab'), tabId: z.string() }),
  z.object({ type: z.literal('closeTab'), tabId: z.string() }),
  z.object({ type: z.literal('dialog-response'), accept: z.boolean(), text: z.string().optional() }),
  z.object({ type: z.literal('auth-response'), cancel: z.boolean().optional(), username: z.string().optional(), password: z.string().optional() }),
  z.object({ type: z.literal('filechooser-response'), files: z.array(z.object({ name: z.string(), mimeType: z.string(), base64: z.string() })) }),
]);

export const browserServerMessageSchema = z.union([
  z.object({ type: z.literal('frame'), data: z.string(), cssW: z.number(), cssH: z.number() }),
  z.object({ type: z.literal('url'), url: z.string() }),
  z.object({ type: z.literal('loading'), loading: z.boolean() }),
  z.object({ type: z.literal('tabs'), tabs: z.array(z.object({ tabId: z.string(), url: z.string().nullable(), loading: z.boolean(), title: z.string().nullable() })) }),
  z.object({ type: z.literal('cursor'), cursor: z.string() }),
  z.object({ type: z.literal('peerCursor'), id: z.number(), x: z.number(), y: z.number() }),
  z.object({ type: z.literal('peerLeft'), id: z.number() }),
  z.object({ type: z.literal('editable'), editable: z.boolean(), requestId: z.number() }),
  z.object({ type: z.literal('clipboard'), text: z.string() }),
  z.object({ type: z.literal('dialog'), dialogType: z.string(), message: z.string(), defaultValue: z.string().optional() }),
  simple('dialog-dismissed'),
  z.object({ type: z.literal('filechooser'), multiple: z.boolean() }),
  simple('filechooser-dismissed'),
  z.object({ type: z.literal('auth'), origin: z.string() }),
  simple('auth-dismissed'),
  z.object({ type: z.literal('error'), message: z.string() }),
  refusalSchema,
]);

const windowTarget = {
  // With `windowId` alone the server is the window's.
  server: z.string().optional(), windowId: z.string().optional(), ref: z.string().optional(), pane: z.string().optional(), target: z.string().optional(),
  cols: z.string().optional(), rows: z.string().optional(), token: z.string(),
};

export const hubWebSockets = {
  'task-logs': {
    summary: "A task's execution log: what there is, then each entry as it is written. The client sends nothing.",
    path: '/ws',
    query: z.object({ mode: z.literal('task-logs'), taskId: z.string(), token: z.string() }),
    serverMessage: taskLogMessageSchema,
  },
  terminal: {
    summary: 'A pane (no `mode`). Text frames both ways: input and output as they are; a client frame `{"type":"resize",...}` resizes. '
      + 'Close codes 4404 / 4410 / 4412 / 4413 say why a pane cannot be shown.',
    path: '/ws',
    query: z.object(windowTarget),
  },
  'terminal-split': {
    summary: 'The same with `frames=split`: binary frames are the terminal (input and output), text frames are JSON control only.',
    path: '/ws',
    query: z.object({ ...windowTarget, frames: z.literal('split') }),
    clientMessage: terminalControlSchema,
    serverMessage: z.union([terminalErrorSchema, refusalSchema]),
  },
  browser: {
    summary: 'One tab of the shared browser: frames and page events out, input and tab operations in.',
    path: '/ws',
    query: z.object({ mode: z.literal('browser'), server: z.string(), group: z.string().optional(), page: z.string().optional(), token: z.string() }),
    clientMessage: browserClientMessageSchema,
    serverMessage: browserServerMessageSchema,
  },
  devtools: {
    summary: 'A relay of the Chrome DevTools Protocol to one page: the messages are CDP\'s, passed as they are.',
    path: '/ws',
    query: z.object({ mode: z.literal('devtools'), target: z.string(), server: z.string().optional(), token: z.string() }),
  },
  session: {
    summary: "`/ws?mode=session&sessionId=`: the text of a headless conversation's agent while it is being written (not stored), one stream event per message, and the requests each time they change.",
    path: '/ws',
    query: z.object({ mode: z.literal('session'), sessionId: z.string(), token: z.string() }),
    serverMessage: z.union([
      z.object({ type: z.literal('partial'), sessionId: z.number(), event: z.record(z.string(), z.unknown()) }),
      z.object({ type: z.literal('requests'), sessionId: z.number(), requests: z.array(sessionRequestSchema) }),
      refusalSchema,
    ]),
  },
  'agent-file-tail': {
    summary: 'On an agent (not the hub): the text of a registered pane-stream file as it grows. `{"error":...}` before closing.',
    path: '/ws',
    query: z.object({ mode: z.literal('file-tail'), path: z.string() }),
  },
} satisfies Record<string, WebSocketDefinition>;

export type TerminalControlMessage = z.infer<typeof terminalControlSchema>;
export type TerminalErrorMessage = z.infer<typeof terminalErrorSchema>;
export type TaskLogMessage = z.infer<typeof taskLogMessageSchema>;
export type BrowserClientMessage = z.infer<typeof browserClientMessageSchema>;
export type BrowserServerMessage = z.infer<typeof browserServerMessageSchema>;
