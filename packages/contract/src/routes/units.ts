import { unclosedWindowSchema } from '../projectDeletion';
import { z } from 'zod';
import { apiErrorSchema, okSchema, runEngineErrorCodeSchema, startOutdatedErrorCodeSchema, threadArchiveErrorCodeSchema, projectClosingErrorCodeSchema, batchOwnerShape } from '../common';
import type { RouteDefinition } from '../route';

const subagentSchema = z.object({ enabled: z.boolean(), provider: z.string(), model: z.string() });
const phaseConfigSchema = z.record(z.string(), z.object({ sidekick: z.string().optional(), enabled: z.boolean().optional() }));
const executionModeSchema = z.enum(['tmux-pipe', 'http-signal']);
const runtimeSchema = z.enum(['tui', 'headless', 'api']);

const unitSchema = z.object({
  id: z.number(),
  name: z.string(),
  unitType: z.string(),
  systemPrompt: z.string().nullable(),
  selfReviewMaxAttempts: z.number(),
  reviewSubagent: subagentSchema.nullable(),
  implementSubagent: subagentSchema.nullable(),
  phaseConfig: phaseConfigSchema.nullable(),
  workerType: z.string().nullable(),
  workerModel: z.string().nullable(),
  workerExtraArgs: z.string().nullable(),
  workerExecutionMode: executionModeSchema,
  workerRuntime: runtimeSchema,
  sleepAfterPush: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** Request bodies are snake_case. */
const unitFields = {
  unit_type: z.string().optional(),
  system_prompt: z.string().nullable().optional(),
  self_review_max_attempts: z.number().optional(),
  review_subagent: subagentSchema.nullable().optional(),
  implement_subagent: subagentSchema.nullable().optional(),
  phase_config: phaseConfigSchema.nullable().optional(),
  worker_type: z.string().nullable().optional(),
  worker_model: z.string().nullable().optional(),
  worker_extra_args: z.string().nullable().optional(),
  worker_execution_mode: executionModeSchema.optional(),
  worker_runtime: runtimeSchema.optional(),
  sleep_after_push: z.boolean().optional(),
};

const logSchema = z.object({
  id: z.number(),
  taskId: z.number().nullable(),
  unitId: z.number(),
  type: z.enum(['llm_request', 'llm_response', 'command', 'output', 'status_change', 'user_comment']),
  content: z.string(),
  createdAt: z.string(),
});

const id = z.object({ id: z.string() });

export const unitRouteContract = {
  'GET /api/units': { summary: 'The Units.', response: z.array(unitSchema) },
  'POST /api/units': {
    summary: 'Create a Unit.',
    body: z.object({ name: z.string(), ...unitFields }),
    response: z.object({ ok: z.literal(true), id: z.number() }),
    errors: { 400: apiErrorSchema, 500: apiErrorSchema },
  },
  'GET /api/units/:id': { summary: 'One Unit.', params: id, response: unitSchema, errors: { 404: apiErrorSchema } },
  'PUT /api/units/:id': {
    summary: 'Change a Unit; a field left out keeps its value.',
    params: id,
    body: z.object({ name: z.string().optional(), ...unitFields }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema },
  },
  'DELETE /api/units/:id': { summary: 'Delete a Unit.', params: id, response: okSchema, errors: { 404: apiErrorSchema } },
  'POST /api/units/:id/execute': {
    summary: 'Run a task with the Unit.',
    params: id,
    body: z.object({ taskId: z.number(), force: z.boolean().optional() }),
    response: okSchema,
    errors: {
      400: apiErrorSchema,
      403: z.object({ error: z.string(), message: z.string().optional(), operation: z.string().optional() }),
      404: apiErrorSchema,
      /**
       * `parent_archived`, `thread_archived`, `project_closing`, `start_stopped`, `run_engine_unsupported` (a steps run), `insufficient_resources` (with the
       * measurement) or `execution_pending_approval` (with a message).
       */
      409: apiErrorSchema.extend({ ...batchOwnerShape, code: z.union([threadArchiveErrorCodeSchema, projectClosingErrorCodeSchema, runEngineErrorCodeSchema]).optional(), resources: z.unknown().optional() }),
      501: apiErrorSchema,
      503: z.object({ error: z.literal('mux_driver_unavailable'), kind: z.string() }),
    },
  },
  'POST /api/units/:id/follow-up': {
    summary: 'Send more instructions to a task.',
    params: id,
    body: z.object({ taskId: z.number(), comment: z.string(), phaseNames: z.array(z.string()).optional() }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema.extend({ ...batchOwnerShape, code: z.union([threadArchiveErrorCodeSchema, projectClosingErrorCodeSchema, runEngineErrorCodeSchema]).optional() }), 501: apiErrorSchema },
  },
  'POST /api/units/:id/stop': {
    summary: "Stop the Unit's runs (of one task, with `taskId`).",
    params: id,
    body: z.object({ taskId: z.number().optional() }).optional(),
    response: z.object({ ok: z.literal(true), stopped: z.boolean() }),
    /** `start_not_stopped`: the task was still starting, and its window was not seen to close. */
    errors: { 409: apiErrorSchema.extend({ window: unclosedWindowSchema.optional() }) },
  },
  'POST /api/units/:id/approve-plan': {
    summary: 'Approve or refuse the plan of a task in `phase_review`.',
    params: id,
    body: z.object({ taskId: z.number(), approved: z.boolean(), feedback: z.string().optional() }),
    response: okSchema,
    /** 409 `plan_outdated` when the task, its run or its plan changed while waiting for the thread lock, or a thread archive refusal. */
    errors: { 400: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema.extend({ ...batchOwnerShape, code: z.union([startOutdatedErrorCodeSchema, threadArchiveErrorCodeSchema, runEngineErrorCodeSchema]).optional() }) },
  },
  'GET /api/units/:id/logs': { summary: "The Unit's execution log.", params: id, response: z.array(logSchema), errors: { 404: apiErrorSchema } },
} satisfies Record<string, RouteDefinition>;
