import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition } from '../route';

// Workflow definitions (TOML) read from the builtin, global and project layers. Read only here; nothing is run.
// An operator-only route (the server's preHandler), so no `access` here.

const inputKindSchema = z.enum(['request', 'pr', 'file', 'period', 'none']);
const triggerKindSchema = z.enum(['now', 'schedule', 'event']);
const eventSchema = z.enum(['issue.labeled', 'pr.merged', 'file.added']);
const verifySchema = z.enum(['push']);
const layerSchema = z.enum(['builtin', 'global', 'project']);
const overrideLayerSchema = z.enum(['builtin', 'global']);

const commonStepFields = {
  id: z.string(),
  label: z.string(),
  after: z.array(z.string()),
  confirm: z.boolean(),
  when: z.record(z.string(), z.string()).optional(),
  profiles: z.array(z.string()).optional(),
  onFail: z.string().optional(),
  maxRetries: z.number().optional(),
};

const stepSchema = z.discriminatedUnion('kind', [
  z.object({
    ...commonStepFields,
    kind: z.literal('agent'),
    skill: z.string(),
    writes: z.boolean(),
    conversation: z.enum(['run', 'new']),
    count: z.number().optional(),
    verify: verifySchema.optional(),
  }),
  z.object({
    ...commonStepFields,
    kind: z.literal('evaluate'),
    question: z.string(),
    choices: z.array(z.string()),
  }),
  z.object({
    ...commonStepFields,
    kind: z.literal('threads'),
    /** The workflow each sub-thread is run with. */
    workflow: z.string(),
    writes: z.literal(true),
  }),
]);

const workflowSchema = z.object({
  name: z.string(),
  label: z.string(),
  description: z.string().optional(),
  /** False: run by other workflows only, never started by itself. */
  standalone: z.boolean(),
  input: z.object({
    kind: inputKindSchema,
    label: z.string(),
    required: z.boolean(),
    example: z.string().optional(),
  }),
  trigger: z.object({
    allow: z.array(triggerKindSchema),
    default: triggerKindSchema,
    events: z.array(eventSchema),
  }),
  target: z.object({ many: z.boolean() }),
  run: z.object({
    each: z.enum(['subthread', 'same_thread']),
    whenWaiting: z.enum(['start_next', 'skip']),
    maxParallel: z.number(),
  }),
  steps: z.array(stepSchema),
});

const loadedWorkflowSchema = z.object({
  workflow: workflowSchema,
  layer: layerSchema,
  overrides: z.array(overrideLayerSchema),
  version: z.string(),
  source: z.string(),
});

const workflowProblemSchema = z.object({
  name: z.string().nullable(),
  layer: layerSchema,
  reason: z.string(),
});

/** A number in a query string: the server's check does not convert it. */
const number = z.string().regex(/^[1-9]\d{0,9}$/);
const projectQuery = z.object({ projectId: number.optional() });

export const workflowRouteContract = {
  'GET /api/workflows': {
    summary: 'Workflow definitions of the builtin and global layers (and of one project with projectId), with the broken files and why.',
    query: projectQuery,
    response: z.object({ workflows: z.array(loadedWorkflowSchema), problems: z.array(workflowProblemSchema) }),
    errors: { 400: invalidRequestSchema },
    validateInput: true,
  },
  'GET /api/workflows/:name': {
    summary: 'One workflow definition with its raw TOML text. 404 when no layer has the name; 409 with the reason when the file that decides the name is broken.',
    params: z.object({ name: z.string() }),
    query: projectQuery,
    response: z.object({ workflow: loadedWorkflowSchema, raw: z.string() }),
    errors: { 400: invalidRequestSchema, 404: apiErrorSchema, 409: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
