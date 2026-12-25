import { z } from 'zod';
import type { RouteDefinition } from '../route';

export const supervisorReportSchema = {
  lastReportedState: z.enum(['active', 'idle']).nullable(),
  lastReportedStatus: z.enum(['working', 'blocked']).nullable(),
  lastReportedDecidedBy: z.enum(['screen', 'title', 'bytes']).nullable(),
};

const supervisorSchema = z.object({
  serverName: z.string(),
  target: z.string(),
  taskId: z.number().nullable(),
  unitId: z.number().nullable(),
  pid: z.number(),
  childCommand: z.string(),
  connectedAt: z.number(),
  lastHeartbeatAt: z.number(),
  ready: z.boolean(),
  bound: z.boolean(),
  lastActivityFrameAt: z.number().nullable(),
  ...supervisorReportSchema,
  muxPaneRef: z.string().nullable(),
  windowId: z.number().optional(),
});

export const supervisorRouteContract = {
  'GET /api/supervisors': {
    summary: 'The tui-supervisor processes connected now.',
    response: z.array(supervisorSchema),
  },
} satisfies Record<string, RouteDefinition>;
