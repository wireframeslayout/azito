import { z } from 'zod';
import type { RouteDefinition } from '../route';
import { agentDescriptionFields, stopReasonSchema } from './activity';
import { supervisorReportSchema } from './supervisors';

const runningOperationSchema = z.object({
  unitId: z.number(),
  taskId: z.number(),
  target: z.string(),
  serverName: z.string(),
  windowId: z.number().optional(),
});

const decidedStateSchema = z.enum(['working', 'blocked', 'error', 'idle', 'offline', 'none']);

const diagnosticRowSchema = z.object({
  serverName: z.string(),
  target: z.string(),
  taskId: z.number().optional(),
  state: decidedStateSchema,
  decidedBy: z.enum(['tier0_supervisor', 'tier0_mux', 'tier1_hook', 'tier2_title', 'tier3_heuristic', 'tier4_probe', 'none']),
  evidenceAt: z.number().optional(),
  refinedBy: z.enum(['tier2_title', 'tier1_hook_stop']).optional(),
  heldForStopHook: z.boolean().optional(),
  hook: z.object({ lastSignalAt: z.number(), lastEvent: z.enum(['start', 'stop']), matchedBy: z.enum(['muxPaneRef', 'windowSpec']).optional() }).optional(),
  mux: z.object({ status: z.enum(['working', 'idle', 'blocked', 'done', 'unknown']), decidedBy: z.string().optional(), at: z.number() }).optional(),
  sessionUpdate: z.object({ from: z.string().nullable(), to: z.string(), at: z.number(), event: z.enum(['start', 'stop', 'session']) }).optional(),
  probe: z.object({
    status: z.enum(['working', 'idle', 'offline']),
    tailState: z.string().optional(),
    lastEntryTimestampMs: z.number().nullable().optional(),
    completedAt: z.number().nullable(),
    interruptedAt: z.number().nullable(),
    snapshotAgeMs: z.number().nullable(),
  }).optional(),
  lastTransition: z.object({ running: z.boolean(), reason: stopReasonSchema.optional(), at: z.number() }).optional(),
  windowId: z.number().optional(),
  projectId: z.number().optional(),
  supervisor: z.object({
    pid: z.number(),
    ready: z.boolean(),
    connectedAt: z.number(),
    lastActivityFrameAt: z.number().nullable(),
    ...supervisorReportSchema,
    bound: z.boolean(),
    muxPaneRef: z.string().nullable(),
  }).optional(),
  supervisorMatchedBy: z.enum(['muxPaneRef', 'windowKey']).nullable().optional(),
});

export const operationRouteContract = {
  'GET /api/operations': {
    summary: 'The execution runs going on now.',
    response: z.array(runningOperationSchema),
    clientRead: true,
  },
  'GET /api/agent-activity': {
    summary: 'The agents running now (operation runs and manually started agent windows).',
    response: z.array(z.object({ ...agentDescriptionFields, running: z.literal(true) })),
    clientRead: true,
  },
  'GET /api/debug/activity': {
    summary: 'Which tier decided each window state (read-only diagnostics).',
    response: z.array(diagnosticRowSchema),
  },
} satisfies Record<string, RouteDefinition>;
