import { z } from 'zod';
import { apiErrorSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';

const blockSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({ kind: z.literal('thinking'), text: z.string() }),
  z.object({ kind: z.literal('tool_use'), name: z.string(), input: z.string(), truncated: z.boolean(), toolUseId: z.string().optional() }),
  z.object({ kind: z.literal('tool_result'), text: z.string(), truncated: z.boolean(), isError: z.boolean().optional() }),
  /** A picture or a file of the conversation. Its bytes are asked for by `mediaId`; they are never in a list of entries. */
  z.object({
    kind: z.literal('media'), mediaId: z.string(), name: z.string(), mediaType: z.string(),
    size: z.number().nullable(), state: z.enum(['ready', 'expired', 'unsupported', 'unreadable']),
    /** Attachments only: the path the message had. Not sent by an agent from before it. */
    path: z.string().optional(),
  }),
]);
export type ContractTranscriptBlock = z.infer<typeof blockSchema>;
const entrySchema = z.object({
  uuid: z.string(),
  type: z.enum(['user', 'assistant', 'system', 'tool', 'other', 'interrupted', 'command', 'interaction']),
  timestamp: z.string().nullable(),
  blocks: z.array(blockSchema),
  commandName: z.string().optional(),
  model: z.string().optional(),
  /** A settled question and its answer (`type: 'interaction'`). */
  interaction: z.object({
    kind: z.literal('question'),
    source: z.object({ origin: z.literal('tool'), name: z.string() }),
    fields: z.array(z.object({
      id: z.string(), label: z.string(), input: z.enum(['select', 'multiselect', 'text']),
      options: z.array(z.object({ value: z.string(), label: z.string(), description: z.string().optional() })).optional(),
    })),
    outcome: z.enum(['answered', 'declined']).optional(),
    answers: z.array(z.object({ fieldId: z.string(), value: z.string() })).optional(),
  }).optional(),
  systemKind: z.enum(['task_notification', 'peer_message', 'compact_summary', 'inserted']).optional(),
  /** Who sent it (`systemKind: 'peer_message'`), when the record says. */
  peerName: z.string().optional(),
  /** The API message an assistant line belongs to (`type: 'assistant'`). */
  messageId: z.string().optional(),
  /** The text a turn ended with: a conversation can be forked from here. */
  turnEnd: z.literal(true).optional(),
});

/** A question that is open now, as the chat card shows it. */
const pendingQuestionSchema = z.object({
  questions: z.array(z.object({
    question: z.string(),
    header: z.string().optional(),
    multiSelect: z.boolean(),
    options: z.array(z.object({ label: z.string(), description: z.string().optional(), hasPreview: z.boolean().optional() })),
  })),
  /** The picker the pane shows; `fingerprint` goes back with an answer. */
  screen: z.object({
    header: z.string(),
    question: z.string(),
    options: z.array(z.object({ number: z.number(), label: z.string(), description: z.string().nullable() })),
    fingerprint: z.string(),
  }).optional(),
  openedAt: z.number(),
  toolUseId: z.string().optional(),
  answerable: z.boolean(),
  answersAsSet: z.literal(true).optional(),
  terminalOnlyReason: z.enum(['not_ask_user_question', 'multiple_questions', 'multi_select', 'preview', 'option_count', 'pane_unknown', 'screen_unreadable', 'cursor_on_free_input']).optional(),
});

/** `mediaUnsupported`: the agent of the server is too old to tell the pictures and files of this conversation. */
const media = { mediaUnsupported: z.literal(true).optional() };
export const olderSchema = z.object({ entries: z.array(entrySchema), prevOffset: z.number(), hasOlder: z.boolean(), ...media });
export const readSchema = z.object({
  entries: z.array(entrySchema), nextOffset: z.number(), truncated: z.boolean(), startOffset: z.number(), hasOlder: z.boolean(), ...media,
});
/** With `before`: the older entries. Otherwise from `offset`, and with `windowId` also what the window is asking. */
const readOrOlderSchema = z.union([
  readSchema.extend({
    pendingInteraction: z.boolean().optional(),
    pendingQuestion: pendingQuestionSchema.optional(),
    pendingContentIssue: z.enum(['too_large', 'invalid_shape', 'no_node']).optional(),
  }),
  olderSchema,
]);

const sessionSchema = z.object({
  sessionId: z.string(), agentType: z.string(), projectDir: z.string(), cwd: z.string().nullable(), mtimeMs: z.number(), sizeBytes: z.number(), preview: z.string(),
});
export const subagentSchema = z.object({
  id: z.string(), name: z.string(), description: z.string(), agentType: z.string(), model: z.string().nullable(), status: z.enum(['finished', 'unknown']),
  toolUseId: z.string().nullable(), startedAtMs: z.number().nullable(),
});
const panesSchema = z.object({
  cwd: z.string().nullable(),
  panes: z.array(z.object({
    paneId: z.string(), sessionName: z.string(), windowIndex: z.number(), windowName: z.string(), paneIndex: z.number(),
    currentPath: z.string(), currentCommand: z.string(), cwdMatch: z.boolean(),
  })),
});

const agentSession = z.object({ agent: z.string(), id: z.string() });
const session = z.object({ sessionId: z.string() });
const paging = { offset: z.string().optional(), before: z.string().optional() };
const input = { paneId: z.string(), text: z.string() };
const signal = { paneId: z.string(), action: z.enum(['interrupt', 'key']), key: z.enum(['Escape', 'C-c']).optional() };

/** An answer that no longer fits says so, with the question as it is now where there is one. */
const answerRefusal = apiErrorSchema.extend({ pendingQuestion: pendingQuestionSchema.optional() });
const notFound = { 404: apiErrorSchema };
/** The host the conversation is on: not reachable (503), too old (501), or answering nonsense (502). */
const host = { 501: apiErrorSchema, 502: apiErrorSchema, 503: apiErrorSchema };
const inputErrors = { 400: apiErrorSchema, ...notFound, 409: apiErrorSchema };
/** `numbers`: the `@W-` references of the message that stopped it. */
const windowInputRefusal = apiErrorSchema.extend({ code: z.string().optional(), numbers: z.array(z.string()).optional() });

/** What the agent's input shows, when that is why nothing was typed. */
const visibleInputSchema = z.object({ text: z.string(), truncated: z.boolean(), fingerprint: z.string() });

export const transcriptRouteContract = {
  'GET /api/transcripts': {
    summary: "The conversations on the hub's machine, newest first.",
    query: z.object({ agent: z.string().optional() }),
    response: z.object({ sessions: z.array(sessionSchema) }),
  },
  'GET /api/transcripts/resolve-window': {
    summary: 'Which conversation the agent of a window is in.',
    query: z.object({ windowId: z.string() }),
    response: z.object({
      resolved: z.boolean(),
      agentType: z.string().optional(),
      sessionId: z.string().optional(),
      paneId: z.string().optional(),
      agentDetected: z.boolean(),
      reason: z.enum(['unsupported_server', 'no_recent_session', 'agent_unreachable', 'agent_outdated', 'agent_bad_response']).optional(),
      slashCommandsVisibleInLog: z.boolean().optional(),
    }),
    errors: { 400: apiErrorSchema, ...notFound },
  },
  'GET /api/windows/:id/media-url': {
    summary: "A short-lived URL of a picture or a file of a window's conversation.",
    params: z.object({ id: z.string() }),
    query: z.object({ mediaId: z.string() }),
    response: z.object({ url: z.string() }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
    validateInput: true,
  },
  'GET /api/transcripts/windows/:windowId/subagents': {
    summary: "The subagents of the window's conversation.",
    params: z.object({ windowId: z.string() }),
    query: z.object({ sessionId: z.string().optional() }),
    response: z.object({ sessionId: z.string(), subagents: z.array(subagentSchema) }),
    errors: { 400: apiErrorSchema, ...notFound, 409: apiErrorSchema, ...host },
  },
  'GET /api/transcripts/windows/:windowId/subagents/:agentId/entries': {
    summary: "A subagent's conversation.",
    params: z.object({ windowId: z.string(), agentId: z.string() }),
    query: z.object({ sessionId: z.string(), ...paging }),
    response: z.union([readSchema, olderSchema]),
    errors: { 400: apiErrorSchema, ...notFound, 409: apiErrorSchema, ...host },
  },
  'POST /api/transcripts/window-input': {
    summary: "Type a message into the window's agent.",
    body: z.object({ windowId: z.number(), ...input, overInput: z.string().regex(/^[0-9a-f]{64}$/).optional() }),
    response: okSchema,
    errors: { ...inputErrors, 400: windowInputRefusal, 409: windowInputRefusal.extend({ input: visibleInputSchema.optional() }) },
  },
  'POST /api/transcripts/window-signal': {
    summary: 'Interrupt the agent, send it a control key, or answer its question.',
    body: z.object({
      windowId: z.number(), paneId: z.string(), action: z.enum(['interrupt', 'key', 'answer', 'answer_set']), key: z.string().optional(),
      toolUseId: z.string().optional(), fingerprint: z.string().optional(), answers: z.array(z.array(z.number())).optional(),
    }),
    response: okSchema,
    errors: { 400: apiErrorSchema, ...notFound, 409: answerRefusal, 503: answerRefusal },
  },
  'GET /api/transcripts/:agent/:id': {
    summary: 'A conversation, read in pieces.',
    params: agentSession,
    query: z.object({ ...paging, windowId: z.string().optional() }),
    response: readOrOlderSchema,
    errors: { 400: apiErrorSchema, ...notFound, ...host },
  },
  'GET /api/transcripts/:agent/:id/panes': {
    summary: 'The panes that may be running the conversation (Claude Code).',
    params: agentSession,
    response: panesSchema,
    errors: { ...notFound, 501: apiErrorSchema },
  },
  'POST /api/transcripts/:agent/:id/input': {
    summary: 'Type a message into a pane (Claude Code).',
    params: agentSession,
    body: z.object(input),
    response: okSchema,
    errors: { ...inputErrors, 501: apiErrorSchema },
  },
  'POST /api/transcripts/:agent/:id/signal': {
    summary: 'Interrupt the agent in a pane, or send it a control key.',
    params: agentSession,
    body: z.object(signal),
    response: okSchema,
    errors: { 400: apiErrorSchema, ...notFound },
  },
  'GET /api/transcripts/:sessionId': {
    summary: 'The older form of reading a Claude Code conversation.',
    params: session,
    query: z.object({ ...paging, windowId: z.string().optional() }),
    response: readOrOlderSchema,
    errors: { 400: apiErrorSchema, ...notFound },
  },
  'GET /api/transcripts/:sessionId/panes': { summary: 'The older form of the pane list.', params: session, response: panesSchema, errors: notFound },
  'POST /api/transcripts/:sessionId/input': {
    summary: 'The older form of typing into a pane.', params: session, body: z.object(input), response: okSchema, errors: inputErrors,
  },
} satisfies Record<string, RouteDefinition>;
