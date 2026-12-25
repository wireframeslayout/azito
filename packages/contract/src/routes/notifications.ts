import { z } from 'zod';
import { apiErrorSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';

const endpointBody = { endpoint: z.string(), serverName: z.string().optional(), target: z.string().optional(), windowId: z.number().optional() };

export const notificationRouteContract = {
  'GET /api/notifications/vapid-public-key': { summary: 'The Web Push public key.', response: z.object({ publicKey: z.string() }) },
  'POST /api/notifications/subscribe': {
    summary: 'Register a Web Push subscription.',
    body: z.object({
      endpoint: z.string(),
      keys: z.object({ p256dh: z.string(), auth: z.string() }),
      /** `ja`, or anything else for English. */
      lang: z.string().optional(),
    }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 500: apiErrorSchema },
  },
  'DELETE /api/notifications/unsubscribe': {
    summary: 'Remove a Web Push subscription.',
    body: z.object({ endpoint: z.string() }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 500: apiErrorSchema },
  },
  'POST /api/notifications/test': {
    summary: 'Send a test push to every subscription. `ok` is false when none got it.',
    response: z.object({ ok: z.boolean(), attempted: z.number(), sent: z.number(), failed: z.number(), pruned: z.number() }),
    errors: { 400: apiErrorSchema },
  },
  'GET /api/agent-watches': {
    summary: "One subscription's one-shot idle watches.",
    query: z.object({ endpoint: z.string() }),
    response: z.array(z.object({ serverName: z.string(), target: z.string(), label: z.string().nullable(), windowId: z.number().nullable() })),
    errors: { 400: apiErrorSchema },
  },
  'POST /api/agent-watches': {
    summary: 'Watch for one agent going idle: by `serverName` and `target`, or by `windowId` alone.',
    body: z.object({ ...endpointBody, label: z.string().optional() }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'DELETE /api/agent-watches': {
    summary: 'Remove a watch: by `windowId`, or by `serverName` and `target`.',
    body: z.object(endpointBody),
    response: okSchema,
    errors: { 400: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
