import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import { EFFORTS, PERMISSION_MODES, modelSchema } from '../executionSettings';
import type { RouteDefinition } from '../route';
import { olderSchema, readSchema, subagentSchema } from './transcripts';

// Headless conversations (chat with an agent that has no terminal). All operator only. The text of a conversation is not
// in the hub's data: `GET /api/sessions/:id/transcript` reads it from the harness's own transcript on the conversation's server.

const numberText = z.string().regex(/^[1-9][0-9]*$/);
const uuid = z.uuid();
/** A byte position in a conversation's file. */
const position = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);
const serverName = z.string().min(1).max(200);
const model = modelSchema;
const effort = z.enum(EFFORTS);
const permissionMode = z.enum(PERMISSION_MODES);
const messageText = z.string().min(1).max(200_000);

export const sessionSchema = z.object({
  id: z.number(),
  /** The W-number shared with windows; never changed or reused. */
  number: z.number().int().positive(),
  taskId: z.number().nullable(),
  projectId: z.number(),
  serverName: z.string(),
  /** The program that runs the AI. A string: a row of one this version does not have is listed too. */
  harness: z.string(),
  /** Whether it can be opened in a CLI window: its harness has one in this version. */
  hasTerminal: z.boolean(),
  harnessSessionId: z.string(),
  cwd: z.string(),
  configDir: z.string().nullable(),
  model: z.string().nullable(),
  effort: effort.nullable(),
  permissionMode,
  owner: z.enum(['chat', 'cli', 'none']),
  messagingEnabled: z.boolean(),
  generation: z.number(),
  /** The CLI window the conversation is open in, while `owner` is `cli`. */
  windowId: z.number().nullable(),
  /** The conversation that window last said it is in; another than `harnessSessionId` after `/clear` or a resume there. */
  cliSessionId: z.string().nullable(),
  runnerInstance: z.number(),
  title: z.string().nullable(),
  /** Why the conversation was stopped and takes no more messages. */
  problem: z.enum(['conversation_conflict', 'fork_point_missing', 'fork_incomplete']).nullable(),
  /** Numbers of windows that name this conversation too: it was taken from them. */
  formerNumbers: z.array(z.number().int().positive()),
  /** Windows it was the last chat to be open in. */
  leftWindows: z.array(z.number().int().positive()),
  /** Set for a conversation forked from a reply of another one. */
  forkedFrom: z.object({
    /** Null once the source's row is gone. */
    sessionId: z.number().nullable(),
    number: z.number().int().positive(),
    title: z.string().nullable(),
    state: z.enum(['open', 'archived', 'deleted']),
    /** The reply it was forked from: the same ID in both conversations. */
    entryUuid: z.string(),
    sourceConversationId: z.string(),
    /** The conversation that was forked: another than `harnessSessionId` after `/clear`. */
    conversationId: z.string(),
    /** Not yet seen to have gone on from that reply: its file may not hold what was taken over. */
    pending: z.boolean(),
    /** False: an earlier version started it as an empty conversation, so nothing was taken over. */
    carried: z.boolean(),
  }).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable(),
  /** `waiting`: a question or permission request is for the user. `background`: only background tasks of the agent run. */
  activity: z.enum(['idle', 'running', 'waiting', 'background', 'needs_resolution', 'unreachable']),
  background: z.array(z.object({ id: z.string(), description: z.string() })),
  /** What the agent will do later (`CronCreate`, `ScheduleWakeup`). `survivesRestart: false`: lost when the process is started again. */
  schedules: z.array(z.object({
    id: z.string(),
    description: z.string(),
    humanSchedule: z.string(),
    recurring: z.boolean(),
    /** Epoch ms; null when not known. */
    nextFireAt: z.number().nullable(),
    expiresAt: z.number(),
    survivesRestart: z.boolean(),
  })),
  /** There may be schedules that are not in `schedules`: not known until the agent lists what it has. */
  schedulesUnknown: z.boolean(),
  /** What the running agent process was started with; null when none is known to run. */
  applied: z.object({ model: z.string().nullable(), effort: effort.nullable(), permissionMode }).nullable(),
  lastTurn: z.enum(['accepted', 'running', 'completed', 'interrupted', 'broken', 'failed']).nullable(),
  /** Which message `lastTurn` is of, and when it ended (UTC, `YYYY-MM-DD HH:MM:SS`; null while it has not). */
  lastTurnId: z.number().nullable(),
  lastTurnEndedAt: z.string().nullable(),
});

const turnSchema = z.object({
  id: z.number(),
  sessionId: z.number(),
  /** The ID the sender gave the message. */
  commandId: z.string(),
  /** `typed`: a message a person sent. `notice`: a notice from another conversation. `answer`: of a confirmation or to-do. */
  kind: z.enum(['typed', 'notice', 'step', 'answer']),
  state: z.enum(['accepted', 'running', 'completed', 'interrupted', 'broken', 'failed']),
  reason: z.string().nullable(),
  resolution: z.enum(['continued', 'ended']).nullable(),
  usage: z.record(z.string(), z.unknown()).nullable(),
  notices: z.array(z.union([
    /** From this turn on it is a new conversation (`/clear`). */
    z.object({ kind: z.literal('conversation_reset'), previousSessionId: z.string() }),
    z.object({ kind: z.literal('background_ended'), tasks: z.array(z.string()) }),
    /** Schedules that ended with the process that held them. */
    z.object({ kind: z.literal('schedules_lost'), descriptions: z.array(z.string()) }),
    z.object({ kind: z.literal('schedules_unreadable') }),
    /** A fork was given what its source had scheduled. */
    z.object({ kind: z.literal('schedules_copied') }),
    z.object({ kind: z.literal('schedules_unsaved') }),
    /** The agent of the server is too old to keep the chat running for schedules a CLI made. */
    z.object({ kind: z.literal('schedules_uncounted') }),
    /** The process was ended for a new start that failed. */
    z.object({ kind: z.literal('schedules_stopped') }),
    /** A question or permission request was refused while no hub was connected. */
    z.object({ kind: z.literal('request_refused'), reason: z.literal('no_hub') }),
    /** Processes that may have been left running; they are not ended, since nothing says they are the agent's. */
    z.object({ kind: z.literal('processes_maybe_left'), pids: z.array(z.number()) }),
    /** The agent was started for this message without the hub's tools (the wiki). */
    z.object({ kind: z.literal('tools_unavailable'), reason: z.enum(['hub_address_local', 'hub_unreachable', 'agent_outdated', 'failed']) }),
  ])),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
});

export const sessionRequestSchema = z.object({
  id: z.number(),
  turnId: z.number().nullable(),
  kind: z.enum(['question', 'permission']),
  tool: z.string(),
  /** A question's `{ questions: [{ question, header, multiSelect, options: [{ label, description, preview? }] }] }`, or the tool's input. Null once closed. */
  input: z.record(z.string(), z.unknown()).nullable(),
  /** `answered`: taken, not yet known to be with the agent. */
  state: z.enum(['open', 'answered', 'delivered', 'expired']),
  /** Why it expired: `cancelled`, `claude_exited`, `runner_lost`, `delivery_unknown`, `no_hub`, `not_waiting`. */
  reason: z.string().nullable(),
  canAllowForSession: z.boolean(),
  /** What allowing for this conversation would apply; null when it cannot be said (then only offer `once`). */
  sessionAllowance: z.array(z.union([
    z.object({ type: z.literal('rule'), tool: z.string(), content: z.string().nullable() }),
    z.object({ type: z.literal('directory'), path: z.string() }),
    /** File edits, and the file commands the harness counts as edits. */
    z.object({ type: z.literal('accept_edits') }),
  ])).nullable(),
  createdAt: z.string(),
  answeredAt: z.string().nullable(),
});

/** `answer` (a question: one entry per question, in order), `allow` (a permission request) or `deny` (either). */
export const answerSchema = z.union([
  z.object({
    action: z.literal('answer'),
    answers: z.array(z.object({ selected: z.array(z.string().max(1000)).max(20), text: z.string().max(10_000).optional() })).min(1).max(10),
  }),
  z.object({ action: z.literal('allow'), scope: z.enum(['once', 'session']) }),
  z.object({ action: z.literal('deny'), message: z.string().max(2000).optional() }),
]);

const sentSchema = z.object({
  turn: turnSchema,
  duplicate: z.boolean(),
  resourceCheck: z.object({ skipped: z.object({ reason: z.enum(['agent_outdated', 'unreachable', 'timeout', 'failed']) }) }).optional(),
});

/** One start of the agent process. */
const launchSchema = z.object({ generation: z.number().int().nonnegative(), instance: z.number().int().nonnegative() });

/** `code` says why; `path` is the folder to trust (`trust_required`), `launches` what to confirm, `reason` why a request expired; `limit` / `serverName` / `scheduled` are the limit that refused a start (`too_many_conversations`), the server it belongs to and the conversations kept for their schedules. */
export const sessionRefusalSchema = apiErrorSchema.extend({ path: z.string().optional(), launches: z.array(launchSchema).optional(), reason: z.string().nullable().optional(),
  windowId: z.number().optional(), window: z.string().optional(), harnessSessionId: z.string().optional(), tasks: z.array(z.string()).optional(),
  processes: z.array(z.string()).optional(),
  /** `schedules_active`: what each scheduled thing does; empty when it is only not known whether something is scheduled. */
  schedules: z.array(z.string()).optional(),
  /** `conversation_changed` / `conversation_unknown`: what to give back with the choice. */
  seen: z.string().nullable().optional(),
  limit: z.number().int().optional(), serverName: z.string().optional(),
  /** `too_many_conversations`: those on that server that keep their place because something is scheduled. */
  scheduled: z.array(z.object({ id: z.number(), number: z.number().int(), title: z.string().nullable() })).optional(),
  /** `reference_not_found` / `too_many_references`: the `@W-` references of the message that stopped it. */
  numbers: z.array(z.string()).optional(),
  /** `id_reused` of a fork: the conversation that request made. */
  sessionId: z.number().optional(),
});
export const sessionResourceErrorSchema = z.object({ error: z.literal('insufficient_resources'), resources: z.record(z.string(), z.unknown()) });

export const sessionErrors = {
  400: z.union([invalidRequestSchema, sessionRefusalSchema]),
  404: sessionRefusalSchema,
  409: z.union([sessionResourceErrorSchema, sessionRefusalSchema]),
  502: sessionRefusalSchema,
};
const errors = sessionErrors;

const params = z.object({ id: numberText });
export const createSessionBodySchema = z.object({
  projectId: z.number().int().positive(),
  serverName,
  cwd: z.string().min(1).optional(),
  taskId: z.number().int().positive().optional(),
  model: model.optional(),
  effort: effort.optional(),
  permissionMode: permissionMode.optional(),
  /** Made by the sender: the same one makes one conversation, also when the first answer was lost. */
  requestId: z.uuid().optional(),
});
/** `endSchedules`: the person agreed to what happens to the schedules; without it, one with schedules is refused (`schedules_active`). */
const endSchedulesBody = z.object({ endSchedules: z.boolean().optional() }).optional();
const byteOffset = z.string().regex(/^(0|[1-9][0-9]{0,14})$/);

export const agentSessionRouteContract = {
  'GET /api/sessions': {
    summary: 'The conversations, newest first. `archived=true` lists the archived ones.',
    query: z.object({ projectId: numberText.optional(), archived: z.enum(['true', 'false']).optional() }),
    response: z.array(sessionSchema),
    errors: sessionErrors,
    validateInput: true,
  },
  'POST /api/sessions': {
    summary: 'A new conversation in a registered project folder or one of its worktrees. Nothing runs until a message is sent.',
    body: createSessionBodySchema,
    status: 201,
    response: sessionSchema,
    errors: sessionErrors,
    validateInput: true,
  },
  'POST /api/sessions/trust': {
    summary: 'The user trusts a project folder: `path` is the one the `trust_required` answer showed.',
    body: z.object({ projectId: z.number().int().positive(), serverName, path: z.string().min(1) }),
    response: z.object({ trusted: z.literal(true) }),
    errors: sessionErrors,
    validateInput: true,
  },
  'GET /api/sessions/:id/subagents': {
    summary: "The subagents of the conversation's current conversation (`sessionId`, from the hub's own record).",
    params,
    response: z.object({ sessionId: z.string(), subagents: z.array(subagentSchema) }),
    errors: { ...errors, 501: apiErrorSchema, 502: apiErrorSchema, 503: apiErrorSchema },
    validateInput: true,
  },
  'GET /api/sessions/:id/subagents/:agentId/entries': {
    summary: "A subagent's conversation.",
    params: z.object({ id: numberText, agentId: z.string().regex(/^[a-zA-Z0-9_-]+$/) }),
    query: z.object({ offset: byteOffset.optional(), before: byteOffset.optional() }),
    response: z.union([readSchema, olderSchema]),
    errors: { ...errors, 501: apiErrorSchema, 502: apiErrorSchema, 503: apiErrorSchema },
    validateInput: true,
  },
  'GET /api/sessions/:id': {
    summary: 'One conversation with its latest turns.',
    params,
    response: z.object({
      session: sessionSchema,
      /** `text`: the message itself, while it is not answered yet. */
      turns: z.array(turnSchema.extend({ text: z.string().nullable() })),
      requests: z.array(sessionRequestSchema),
      /** IDs the conversation had before: their text is read like the current one's. */
      conversations: z.array(z.object({ harnessSessionId: z.string(), endedAt: z.string() })),
      /** The conversations forked from replies of this one. */
      forks: z.array(z.object({ sessionId: z.number(), number: z.number(), title: z.string().nullable(), entryUuid: z.string(), archived: z.boolean() })),
    }),
    errors,
    validateInput: true,
  },
  'GET /api/sessions/:id/transcript': {
    summary: "The text of a conversation, read in pieces from the files on its server. Without `conversation`: the one it is in now.",
    params,
    query: z.object({ conversation: uuid.optional(), offset: position.optional(), before: position.optional() }),
    response: z.union([readSchema, olderSchema]),
    /** 404 `conversation_not_found` / `conversation_missing`; 501, 502, 503: the server's files cannot be read. */
    errors: { ...errors, 501: apiErrorSchema, 502: apiErrorSchema, 503: apiErrorSchema },
    validateInput: true,
  },
  'GET /api/sessions/:id/media-url': {
    summary: 'A short-lived URL of a picture or a file of a conversation.',
    params,
    query: z.object({ mediaId: z.string() }),
    response: z.object({ url: z.string() }),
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
  'POST /api/sessions/:id/forks': {
    summary: 'A new conversation that takes over this one up to a finished reply. Nothing runs until a message is sent. `requestId`: the same one makes one.',
    params,
    body: z.object({
      requestId: uuid,
      entryUuid: z.string().min(1).max(200),
      title: z.string().min(1).max(200).optional(),
      cwd: z.string().min(1).optional(),
    }),
    status: 201,
    response: sessionSchema,
    errors,
    validateInput: true,
  },
  'GET /api/sessions/:id/fork-preview': {
    summary: 'The uncommitted changes of the folder of a conversation, told before forking into another one. Null: they could not be counted.',
    params,
    response: z.object({ uncommitted: z.number().int().nonnegative().nullable() }),
    errors,
    validateInput: true,
  },
  'POST /api/sessions/:id/terminal': {
    summary: 'Open the conversation in a CLI window (`claude --resume`). The chat cannot write to it until it is taken back. '
      + 'Refused while something of the chat is running or waiting (`busy`, `waiting_input`, `background_running`, `earlier_pending`), '
      + 'and without `endSchedules` while something is scheduled (`schedules_active`).',
    params,
    body: endSchedulesBody,
    response: z.object({ windowId: z.number() }),
    errors,
    validateInput: true,
  },
  'POST /api/sessions/:id/chat': {
    summary: 'Take the conversation back into the chat; its CLI window is closed. `terminal_running`: send `end` and its `running` as `endSeen` to end what runs there. '
      + '`conversation_changed` / `conversation_unknown`: say which conversation to go on with (`conversation`, `seen`). '
      + '`terminal_occupied`: another claude runs in the window.',
    params,
    body: z.object({
      /** End the `claude` that has the conversation in the CLI window. */
      end: z.boolean().optional(),
      /** With `end`: the `running` of the `terminal_running` refusal that was agreed to; another one is asked about again. */
      endSeen: z.string().max(1000).optional(),
      conversation: z.enum(['terminal', 'chat']).optional(),
      /** With `conversation`: the refusal's `seen`, given back as it was (null when it gave none). */
      seen: z.string().max(100).nullable().optional(),
    }),
    response: sessionSchema,
    errors,
    validateInput: true,
  },
  'GET /api/windows/:id/session': {
    summary: 'Whether the conversation of a terminal window can be moved into a chat now, and what is typed there and not sent. Nothing is ended or written.',
    params,
    query: z.object({ projectId: numberText }),
    response: z.object({
      /** Why not, and nothing to try; `path` is the folder to trust, `tasks` what still runs, `sessionId` the chat that has it already. */
      refusal: sessionRefusalSchema.extend({ code: z.string() }).nullable(),
      draft: z.object({ text: z.string(), truncated: z.boolean(), fingerprint: z.string() }).nullable(),
      /** What tells the user which conversation would be moved. */
      conversation: z.object({ title: z.string().nullable(), lastMessage: z.string().nullable() }).nullable(),
    }),
    errors,
    validateInput: true,
  },
  'POST /api/windows/:id/session': {
    summary: 'Move the conversation of a Claude Code terminal window into a chat: its Claude Code is ended and the window closed. '
      + 'Refusals and their answers (`end`, `endSeen`, `conversation`, `seen`) are those of `POST /api/sessions/:id/chat`; a refusal with `sessionId` '
      + 'left a chat the CLI has, to go on with from there.',
    params,
    body: z.object({
      projectId: z.number().int().positive(),
      permissionMode,
      end: z.boolean().optional(),
      endSeen: z.string().max(1000).optional(),
      conversation: z.enum(['terminal', 'chat']).optional(),
      seen: z.string().max(100).nullable().optional(),
      /** The `fingerprint` of the input that was shown; left out when none was. Another one is refused (`draft_changed`). */
      draft: z.string().max(100).optional(),
    }),
    status: 201,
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
  'POST /api/sessions/:id/requests/:requestId/answer': {
    summary: 'Answer a question or permission request. The first answer wins (409 `already_answered` for a later one).',
    params: z.object({ id: numberText, requestId: numberText }),
    body: answerSchema,
    response: z.object({ request: sessionRequestSchema }),
    errors,
    validateInput: true,
  },
  'POST /api/sessions/:id/confirm-stopped': {
    summary: 'After a start was refused with `unconfirmed_processes`: the user has checked the `launches` it named. Ends nothing.',
    params,
    body: z.object({ launches: z.array(launchSchema).min(1).max(100) }),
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
    summary: 'Archive an idle conversation and end its process. Refused without `endSchedules` while something is scheduled (`schedules_active`).',
    params,
    body: endSchedulesBody,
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
