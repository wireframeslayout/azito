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

const messageSchema = z.object({
  id: z.string(),
  /** The first message of the exchange. */
  threadId: z.string(),
  replyTo: z.string().nullable(),
  from: z.object({ number: numberText, name: z.string() }),
  to: z.object({ number: numberText }),
  text: z.string(),
  state: messageState,
  /** Why it is still pending, why it failed, or why a terminal notice is still unread. */
  reason: z.string().nullable(),
  createdAt: z.string(),
  notifiedAt: z.string().nullable(),
  readAt: z.string().nullable(),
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
  harness: z.enum(['claude', 'codex', 'generic']),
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
    summary: 'The latest messages sent to or by a conversation, newest first (up to 100). A CLI window number resolves to its chat.',
    query: z.object({ number: numberText }),
    response: z.array(messageSchema),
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
