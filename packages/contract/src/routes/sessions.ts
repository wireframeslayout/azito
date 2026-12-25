import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition, WebSocketDefinition } from '../route';

// Headless conversations (chat with an agent that has no terminal). All operator only. The text of a conversation is not
// here: it is read from the harness's own transcript (`GET /api/transcripts/claude/:harnessSessionId`).

const numberText = z.string().regex(/^[1-9][0-9]*$/);
const uuid = z.uuid();
const serverName = z.string().min(1).max(200);
const model = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._\[\]:-]{0,99}$/);
const effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
/** `bypassPermissions`: no prompts (the default). `default`: ask before changes and commands. */
const permissionMode = z.enum(['bypassPermissions', 'default']);
const messageText = z.string().min(1).max(200_000);

const sessionSchema = z.object({
  id: z.number(),
  taskId: z.number().nullable(),
  projectId: z.number(),
  serverName: z.string(),
  harness: z.literal('claude'),
  harnessSessionId: z.string(),
  cwd: z.string(),
  configDir: z.string().nullable(),
  model: z.string().nullable(),
  effort: effort.nullable(),
  permissionMode,
  owner: z.enum(['chat', 'cli', 'none']),
  generation: z.number(),
  runnerInstance: z.number(),
  title: z.string().nullable(),
  /** `conversation_conflict`: the conversation was stopped and takes no more messages. */
  problem: z.literal('conversation_conflict').nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable(),
  /** `background`: no turn is going on, but background tasks of the agent still run. */
  activity: z.enum(['idle', 'running', 'background', 'needs_resolution']),
  background: z.array(z.object({ id: z.string(), description: z.string() })),
});

const turnSchema = z.object({
  id: z.number(),
  sessionId: z.number(),
  /** The ID the sender gave the message. */
  commandId: z.string(),
  state: z.enum(['accepted', 'running', 'completed', 'interrupted', 'broken', 'failed']),
  reason: z.string().nullable(),
  resolution: z.enum(['continued', 'ended']).nullable(),
  usage: z.record(z.string(), z.unknown()).nullable(),
  notices: z.array(z.union([
    z.object({ kind: z.literal('request_refused'), requestId: z.string(), tool: z.string() }),
    /** From this turn on it is a new conversation (`/clear`). */
    z.object({ kind: z.literal('conversation_reset'), previousSessionId: z.string() }),
    z.object({ kind: z.literal('background_ended'), tasks: z.array(z.string()) }),
    /** Processes that may have been left running; they are not ended, since nothing says they are the agent's. */
    z.object({ kind: z.literal('processes_maybe_left'), pids: z.array(z.number()) }),
  ])),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
});

const sentSchema = z.object({
  turn: turnSchema,
  duplicate: z.boolean(),
  resourceCheck: z.object({ skipped: z.object({ reason: z.enum(['agent_outdated', 'unreachable', 'timeout', 'failed']) }) }).optional(),
});

/** `code` says why; `path` is the folder to trust (`trust_required`). */
const refusalSchema = apiErrorSchema.extend({ path: z.string().optional() });
const resourcesSchema = z.object({ error: z.literal('insufficient_resources'), resources: z.record(z.string(), z.unknown()) });

const errors = {
  400: z.union([invalidRequestSchema, refusalSchema]),
  404: refusalSchema,
  409: z.union([resourcesSchema, refusalSchema]),
  502: refusalSchema,
};

const params = z.object({ id: numberText });

export const sessionRouteContract = {
  'GET /api/sessions': {
    summary: 'The conversations, newest first. `archived=true` lists the archived ones.',
    query: z.object({ projectId: numberText.optional(), archived: z.enum(['true', 'false']).optional() }),
    response: z.array(sessionSchema),
    errors,
    validateInput: true,
  },
  'POST /api/sessions': {
    summary: 'A new conversation in a registered project folder or one of its worktrees. Nothing runs until a message is sent.',
    body: z.object({
      projectId: z.number().int().positive(),
      serverName,
      cwd: z.string().min(1).optional(),
      taskId: z.number().int().positive().optional(),
      model: model.optional(),
      effort: effort.optional(),
      permissionMode: permissionMode.optional(),
    }),
    status: 201,
    response: sessionSchema,
    errors,
    validateInput: true,
  },
  'POST /api/sessions/trust': {
    summary: 'The user trusts a project folder: `path` is the one the `trust_required` answer showed.',
    body: z.object({ projectId: z.number().int().positive(), serverName, path: z.string().min(1) }),
    response: z.object({ trusted: z.literal(true) }),
    errors,
    validateInput: true,
  },
  'GET /api/sessions/:id': {
    summary: 'One conversation with its latest turns.',
    params,
    response: z.object({
      session: sessionSchema,
      turns: z.array(turnSchema),
      /** IDs the conversation had before: their text is read like the current one's. */
      conversations: z.array(z.object({ harnessSessionId: z.string(), endedAt: z.string() })),
    }),
    errors,
    validateInput: true,
  },
  'PATCH /api/sessions/:id': {
    summary: 'Name and settings. Settings take effect from the next start of the agent process.',
    params,
    body: z.object({
      title: z.string().max(200).nullable().optional(),
      model: model.nullable().optional(),
      effort: effort.nullable().optional(),
      permissionMode: permissionMode.optional(),
    }),
    response: sessionSchema,
    errors,
    validateInput: true,
  },
  'POST /api/sessions/:id/turns': {
    summary: 'Send a message. `id` is a UUID the sender makes: the same one is accepted once.',
    params,
    body: z.object({ id: uuid, text: messageText }),
    status: 202,
    response: sentSchema,
    errors,
    validateInput: true,
  },
  'POST /api/sessions/:id/interrupt': {
    summary: 'Stop the turn the agent is in. Background tasks may be stopped with it.',
    params,
    response: z.object({ interrupted: z.boolean() }),
    errors,
    validateInput: true,
  },
  'POST /api/sessions/:id/confirm-stopped': {
    summary: 'After a start was refused with `unconfirmed_processes`: the user has checked, and continues. Ends nothing.',
    params,
    response: z.object({ confirmed: z.literal(true) }),
    errors,
    validateInput: true,
  },
  'POST /api/sessions/:id/background/stop': {
    summary: 'Stop one background task of the agent.',
    params,
    body: z.object({ taskId: z.string().min(1).max(200) }),
    response: z.object({ stopped: z.boolean() }),
    errors,
    validateInput: true,
  },
  'POST /api/sessions/:id/archive': {
    summary: 'Archive an idle conversation and end its process.',
    params,
    response: z.object({ archived: z.literal(true) }),
    errors,
    validateInput: true,
  },
  'POST /api/sessions/:id/turns/:turnId/resolve': {
    summary: 'Decide about a broken turn: `continue` (with a new message ID) or `end`.',
    params: z.object({ id: numberText, turnId: numberText }),
    body: z.union([z.object({ action: z.literal('continue'), id: uuid }), z.object({ action: z.literal('end') })]),
    response: z.object({ turn: turnSchema.nullable() }),
    errors,
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;

export const sessionWebSockets = {
  session: {
    summary: "`/ws?mode=session&sessionId=`: the agent's text while it is being written (not stored), one stream event per message.",
    path: '/ws',
    query: z.object({ mode: z.literal('session'), sessionId: numberText }),
    serverMessage: z.object({ type: z.literal('partial'), sessionId: z.number(), event: z.record(z.string(), z.unknown()) }),
  },
} satisfies Record<string, WebSocketDefinition>;
