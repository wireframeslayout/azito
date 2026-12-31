import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

// The executions of a task. A new run is made each time the task is executed again; what follows (a follow-up, a resume)
// goes on with it. A run that only waits to be started is not listed.

export const runSchema = z.object({
  id: z.number(),
  taskId: z.number(),
  /** 1, 2, ... within the task. */
  number: z.number(),
  status: z.string(),
  /** Which execution system carries the run out. */
  engine: z.enum(['legacy', 'steps']),
  currentPhase: z.string().nullable(),
  unitId: z.number().nullable(),
  serverName: z.string().nullable(),
  baseBranch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  worktreeBranch: z.string().nullable(),
  agentSessionId: z.string().nullable(),
  prUrl: z.string().nullable(),
  pendingQuestions: z.string().nullable(),
  /** Made from what the task itself held before runs existed. */
  migrated: z.boolean(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  /** `superseded`: the next execution took its place while it was still working. */
  endReason: z.enum(['superseded', 'withdrawn']).nullable(),
  createdAt: z.string(),
});

export const runRouteContract = {
  'GET /api/tasks/:id/runs': {
    summary: "A task's runs, oldest first. A task key reads its own only.",
    response: z.array(runSchema),
    errors: { 404: apiErrorSchema },
    validateInput: true,
    params: z.object({ id: z.string() }),
  },
} satisfies Record<string, RouteDefinition>;
