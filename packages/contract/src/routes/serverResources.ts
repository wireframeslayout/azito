import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

const measurementSchema = z.object({
  memAvailablePercent: z.number(),
  /** null: the host has no load average (Windows). */
  loadPerCore: z.number().nullable(),
  memTotalBytes: z.number(),
  memAvailableBytes: z.number(),
  diskUsedPercent: z.number().nullable(),
  diskUsedBytes: z.number().nullable(),
  diskTotalBytes: z.number().nullable(),
});

export const serverResourceRouteContract = {
  'GET /api/servers/:name/resources': {
    summary: 'Measured resources of one server; `detail=1` adds the memory of each window.',
    params: z.object({ name: z.string() }),
    query: z.object({ detail: z.string().optional() }),
    response: z.object({
      enabled: z.boolean(),
      memAvailablePercentMin: z.number(),
      loadPerCoreMax: z.number(),
      serverName: z.string(),
      type: z.enum(['local', 'ssh', 'agent']),
      measurement: measurementSchema.nullable(),
      unavailable: z.object({ reason: z.enum(['agent_outdated', 'unreachable', 'timeout', 'failed']) }).nullable(),
      windows: z.array(z.object({ target: z.string(), ref: z.string(), rssBytes: z.number() })).optional(),
    }),
    errors: { 404: apiErrorSchema },
    clientRead: true,
  },
} satisfies Record<string, RouteDefinition>;
