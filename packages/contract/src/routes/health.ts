import { z } from 'zod';
import type { RouteDefinition } from '../route';

export const healthRouteContract = {
  'GET /api/health': {
    summary: 'Liveness, version and hub-wide capability flags. No authentication.',
    selfAuthenticated: true,
    response: z.object({
      status: z.literal('ok'),
      uptime: z.number(),
      timestamp: z.string(),
      version: z.string(),
      apiVersion: z.number().int(),
      features: z.array(z.string()),
      deployMode: z.enum(['systemd', 'launchd', 'taskscheduler', 'source']),
      scopedAuthEnabled: z.boolean(),
      commit: z.string().optional(),
      bundleHash: z.string().optional(),
    }),
  },
} satisfies Record<string, RouteDefinition>;
