import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

export const notificationRouteContract = {
  'POST /api/notifications/subscribe': {
    summary: 'Register a Web Push subscription.',
    body: z.object({
      endpoint: z.string(),
      keys: z.object({ p256dh: z.string(), auth: z.string() }),
      /** `ja`, or anything else for English. */
      lang: z.string().optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    errors: { 400: apiErrorSchema, 500: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
