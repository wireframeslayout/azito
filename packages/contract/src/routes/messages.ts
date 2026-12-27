import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition } from '../route';

// Messages between conversations. Operator only: the tools a conversation's agent uses are at /api/mcp.

const numberText = z.string().regex(/^W-[1-9][0-9]*$/);
const messageState = z.enum(['pending', 'notified', 'read', 'failed']);

const messageSchema = z.object({
  id: z.string(),
  /** The first message of the exchange. */
  threadId: z.string(),
  replyTo: z.string().nullable(),
  from: z.object({ number: numberText, name: z.string() }),
  to: z.object({ number: numberText }),
  text: z.string(),
  state: messageState,
  /** Why it is still pending, or why it failed. */
  reason: z.string().nullable(),
  createdAt: z.string(),
  notifiedAt: z.string().nullable(),
  readAt: z.string().nullable(),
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
    summary: 'Turn messaging on or off for a chat or a terminal window.',
    body: z.object({ number: numberText, enabled: z.boolean() }),
    response: z.object({ number: numberText, enabled: z.boolean() }),
    errors,
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
