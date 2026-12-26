import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

const rowSchema = z.object({
  id: z.number(),
  ts: z.string(),
  actorClass: z.enum(['operator', 'task', 'trigger', 'runtime', 'agent', 'client', 'session']),
  actorId: z.number().nullable(),
  event: z.string(),
  detail: z.record(z.string(), z.unknown()).nullable(),
});

export const auditRouteContract = {
  'GET /api/audit-log': {
    summary: 'The newest audit log rows first. `limit`: a positive integer, 100 by default, at most 500.',
    query: z.object({ limit: z.string().optional() }),
    response: z.array(rowSchema),
    errors: { 400: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
