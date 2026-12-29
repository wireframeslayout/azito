import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition } from '../route';

// Messages between conversations. Operator only: the tools a conversation's agent uses are at /api/mcp, and the command
// a terminal's Claude Code runs (`azito-message.mjs`) calls the operator routes below with the window's UI token.

const numberText = z.string().regex(/^W-[1-9][0-9]*$/);
const uuid = z.uuid();
const messageState = z.enum(['pending', 'notified', 'read', 'failed']);
const conversationKind = z.enum(['chat', 'terminal']);
const sessionActivity = z.enum(['idle', 'running', 'waiting', 'background', 'needs_resolution', 'unreachable']);
const messageText = z.string().min(1).max(64_000);
const messageId = z.object({ id: uuid });
const harness = z.enum(['claude', 'codex', 'generic']);
const messageDirection = z.enum(['in', 'out']);
/** Comma-separated message IDs, 1 to 100. */
const messageIds = z.string().refine((value) => {
  const ids = value.split(',');
  return ids.length <= 100 && ids.every((id) => uuid.safeParse(id).success);
}, 'Expected 1 to 100 comma-separated message IDs');

const messageSchema = z.object({
  id: z.string(),
  /** The first message of the exchange. */
  threadId: z.string(),
  replyTo: z.string().nullable(),
  from: z.object({ number: numberText, name: z.string() }),
  /** `name` is the receiver's name now (`from.name` is the one it was sent under). */
  to: z.object({ number: numberText, name: z.string() }),
  /** `out`: sent by the conversation asked about; `in`: received by it. */
  direction: messageDirection,
  text: z.string(),
  state: messageState,
  /** Why it is still pending, why it failed, or why a terminal notice is still unread. */
  reason: z.string().nullable(),
  createdAt: z.string(),
  notifiedAt: z.string().nullable(),
  readAt: z.string().nullable(),
});

const messagesOverviewSchema = z.object({
  /** The canonical number: asked with a CLI window's number, its chat's. */
  number: numberText,
  /** Whether messaging can be turned on for this conversation. */
  available: z.boolean(),
  enabled: z.boolean(),
  /** Whether a notice reaches this conversation by itself. */
  wakes: z.boolean(),
  harness: harness.nullable(),
  /** Null when not known (a terminal window). */
  asksPermission: z.boolean().nullable(),
  /** Messages sent and received at or after `since`. */
  countSince: z.number().int(),
  /** The one written with last comes first. */
  peers: z.array(z.object({
    number: numberText,
    /** The name now; for a conversation that is gone, the one it last wrote under, or its number. */
    name: z.string(),
    /** Null when the conversation is gone. */
    harness: harness.nullable(),
    /** False when the conversation is gone or archived. */
    exists: z.boolean(),
    count: z.number().int(),
    last: z.object({
      id: z.string(),
      direction: messageDirection,
      /** The first 120 characters, line breaks as spaces. */
      excerpt: z.string(),
      state: messageState,
      reason: z.string().nullable(),
      createdAt: z.string(),
    }),
  })),
});

const messagePeerSchema = z.object({
  number: numberText,
  /** `chat`: a headless conversation (including one opened in the CLI); `terminal`: a terminal window running an agent. */
  kind: conversationKind,
  name: z.string(),
  project: z.string(),
  /** The chat's activity; null for a terminal window. */
  activity: sessionActivity.nullable(),
  /** The harness the peer runs (`claude` for chats, the window's worker type for terminals). */
  harness,
  /** Whether a notice reaches the peer by itself; false when the peer reads its inbox. */
  wakes: z.boolean(),
});

const messageSentSchema = z.object({
  id: z.string(),
  state: messageState,
  /** Whether a notice reaches the receiver by itself; false when it will read the message from its inbox. */
  wakes: z.boolean(),
});

const messageInboxItemSchema = z.object({
  id: uuid,
  from: z.object({ number: numberText, name: z.string() }),
  sentAt: z.string(),
});

const messageReadSchema = z.object({
  id: z.string(),
  from: z.object({ number: numberText, name: z.string() }),
  sentAt: z.string(),
  replyTo: z.string().nullable(),
  notice: z.string(),
  text: z.string(),
});

const errors = {
  400: z.union([invalidRequestSchema, apiErrorSchema]),
  404: apiErrorSchema,
  409: apiErrorSchema,
};

export const messageRouteContract = {
  'GET /api/messages': {
    summary: 'The latest messages sent to or by a conversation, newest first (up to 100), narrowed by `with` (a peer) or `ids`. A CLI window number resolves to its chat. Marks nothing read.',
    query: z.object({ number: numberText, with: numberText.optional(), ids: messageIds.optional() }),
    response: z.array(messageSchema),
    errors,
    validateInput: true,
  },
  'GET /api/messages/overview': {
    summary: 'Who a conversation has been writing with: its own messaging state and, for each peer, the count and the latest message. `since` is the start of the viewer\'s day. Marks nothing read.',
    query: z.object({ number: numberText, since: z.iso.datetime({ offset: true }) }),
    response: messagesOverviewSchema,
    errors,
    validateInput: true,
  },
  'PUT /api/messages/enabled': {
    summary: 'Turn messaging on or off for a chat or a terminal window. Enabling a terminal needs its Claude Code started again.',
    body: z.object({ number: numberText, enabled: z.boolean() }),
    response: z.object({ number: numberText, enabled: z.boolean(), restartNeeded: z.boolean() }),
    errors,
    validateInput: true,
  },
  'GET /api/messages/whoami': {
    summary: 'The conversation at a pane on a server, by its canonical W-number. A CLI window resolves to its chat.',
    query: z.object({ server: z.string().min(1), pane: z.string().min(1) }),
    response: z.object({
      number: numberText,
      kind: conversationKind,
      name: z.string(),
      project: z.string(),
      enabled: z.boolean(),
    }),
    errors,
    validateInput: true,
  },
  'GET /api/messages/peers': {
    summary: 'The other conversations that accept messages from this numbered conversation, including messageable terminal windows.',
    query: z.object({ as: numberText }),
    response: z.array(messagePeerSchema),
    errors,
    validateInput: true,
  },
  'GET /api/messages/inbox': {
    summary: 'The unread messages sent to a numbered conversation, newest first (up to 50). Never includes the body.',
    query: z.object({ as: numberText }),
    response: z.array(messageInboxItemSchema),
    errors,
    validateInput: true,
  },
  'POST /api/messages': {
    summary: 'Send a message from one numbered conversation to another. `from` is the caller\'s declaration, not proof.',
    body: z.object({ from: numberText, to: numberText, text: messageText, id: uuid.optional() }),
    response: messageSentSchema,
    errors,
    validateInput: true,
  },
  'POST /api/messages/:id/read': {
    summary: 'Read a message sent to a numbered conversation. `as` is the caller\'s declaration, not proof.',
    params: messageId,
    body: z.object({ as: numberText }),
    response: messageReadSchema,
    errors,
    validateInput: true,
  },
  'POST /api/messages/:id/reply': {
    summary: 'Reply to a message from a numbered conversation, in the same exchange. `from` is the caller\'s declaration, not proof.',
    params: messageId,
    body: z.object({ from: numberText, text: messageText, id: uuid.optional() }),
    response: messageSentSchema,
    errors,
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
