import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';
import { branchNameSchema, stepViewSchema, targetViewSchema } from './workflowRuns';

// Automations: a workflow, what it works on and what starts it, on a thread of its own. Operator only (`access.ts`).

const idText = z.string().regex(/^[1-9][0-9]*$/);
const params = z.object({ id: idText });
const name = z.string().trim().min(1).max(100);

const timeZone = z.string().min(1).max(100);
// Each is written once: a body refuses what it does not know, an answer does not forbid it.
const scheduleTrigger = z.object({
  kind: z.literal('schedule'),
  /** A list of weekdays counts from Sunday = 0. */
  days: z.union([z.literal('daily'), z.literal('weekdays'), z.array(z.number().int().min(0).max(6)).min(1).max(7)]),
  /** Local times of `timeZone`, `HH:MM`. */
  times: z.array(z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)).min(1).max(4),
  timeZone,
});
const issueTrigger = z.object({ kind: z.literal('issue') });

const fixedTarget = z.object({ kind: z.literal('fixed'), request: z.string().trim().min(1).max(100_000) });
const issuesTarget = z.object({
  kind: z.literal('issues'),
  repositoryId: z.number().int().positive(),
  /** Empty: every issue, which a public repository cannot be asked for. */
  labels: z.array(z.string().trim().min(1).max(100).regex(/^[^,]+$/)).max(20),
  /** Authors whose issues start without a person's approval. */
  allowedAuthors: z.array(z.string().trim().min(1).max(100)).max(100),
});

const triggerSchema = z.discriminatedUnion('kind', [scheduleTrigger, issueTrigger]);
const targetSchema = z.discriminatedUnion('kind', [fixedTarget, issuesTarget]);

const settingsShape = {
  name,
  workflow: z.string().min(1).max(100),
  defaultProfile: z.string().min(1).max(100),
  /** Null: the server the project's threads run on. */
  serverName: z.string().min(1).max(100).nullable(),
  /** Null: the project's own. */
  baseBranch: branchNameSchema.nullable(),
  trigger: triggerSchema,
  target: targetSchema,
  maxParallel: z.number().int().min(1).max(3),
};

const bodyShape = {
  ...settingsShape,
  trigger: z.discriminatedUnion('kind', [scheduleTrigger.strict(), issueTrigger.strict()]),
  target: z.discriminatedUnion('kind', [fixedTarget.strict(), issuesTarget.strict()]),
};

const createBodySchema = z.object({
  ...bodyShape,
  serverName: settingsShape.serverName.optional(),
  baseBranch: settingsShape.baseBranch.optional(),
  /** Left out: what the workflow says, 3 at most. */
  maxParallel: settingsShape.maxParallel.optional(),
  projectId: z.number().int().positive(),
  /** A thread of the project without a parent. Left out: one is made with the automation. */
  threadId: z.number().int().positive().optional(),
}).strict();

const updateBodySchema = z.object({ ...bodyShape, rev: z.number().int().positive() }).strict();

export const automationSchema = z.object({
  id: z.number(),
  threadId: z.number(),
  projectId: z.number(),
  ...settingsShape,
  enabled: z.boolean(),
  pausedReason: z.string().nullable(),
  rev: z.number(),
  /** Null for what no time starts. */
  nextRunAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const automationPreviewSchema = z.object({
  automation: automationSchema,
  /** Of the settings and everything a run is made of but what differs from run to run. Null while there are problems. */
  fingerprint: z.string().nullable(),
  workflow: z.object({ name: z.string(), label: z.string(), layer: z.enum(['builtin', 'global', 'project']) }).nullable(),
  steps: z.array(stepViewSchema),
  target: targetViewSchema,
  /** The repository whose issues are read. */
  issueRepository: z.object({
    provider: z.string(), url: z.string().nullable(), owner: z.string().nullable(), repoName: z.string().nullable(),
  }).nullable(),
  problems: z.array(z.object({
    stepId: z.string().nullable(),
    code: z.string(),
    message: z.string(),
    detail: z.string().optional(),
  })),
});

export type AutomationTrigger = z.infer<typeof triggerSchema>;
export type AutomationTarget = z.infer<typeof targetSchema>;
export type AutomationCreate = z.infer<typeof createBodySchema>;
export type AutomationUpdate = z.infer<typeof updateBodySchema>;
export type AutomationView = z.infer<typeof automationSchema>;
export type AutomationPreviewView = z.infer<typeof automationPreviewSchema>;

/** `code` of each field says why in a way a screen can put into its own words. */
const errorSchema = apiErrorSchema.extend({
  code: z.string().optional(),
  fields: z.array(z.object({ field: z.string(), code: z.string(), message: z.string() })).optional(),
});
const errors = { 400: z.union([invalidRequestSchema, errorSchema]), 404: errorSchema, 409: errorSchema };

export const automationRouteContract = {
  'GET /api/automations': {
    summary: 'The automations, of one project or one thread when asked.',
    query: z.object({ projectId: idText.optional(), threadId: idText.optional() }),
    response: z.object({ automations: z.array(automationSchema) }),
    errors: { 400: invalidRequestSchema },
    validateInput: true,
  },
  'POST /api/automations': {
    summary: 'Make an automation and, unless one is named, its thread. It starts nothing until it is turned on.',
    body: createBodySchema,
    status: 201,
    response: automationSchema,
    errors,
    validateInput: true,
  },
  'GET /api/automations/:id': {
    summary: 'Read one automation.',
    params,
    response: automationSchema,
    errors,
    validateInput: true,
  },
  'PUT /api/automations/:id': {
    summary: 'Replace the settings if `rev` is current; an approval given before is gone. 409 `rev_conflict` carries what is there.',
    params,
    body: updateBodySchema,
    response: automationSchema,
    // With `rev_conflict`: the automation as it is now.
    errors: { ...errors, 409: errorSchema.extend({ automation: automationSchema.optional() }) },
    validateInput: true,
  },
  'DELETE /api/automations/:id': {
    summary: 'Delete an automation. Its thread and what was made there stay.',
    params,
    response: okSchema,
    errors,
    validateInput: true,
  },
  'POST /api/automations/:id/preview': {
    summary: 'What the automation would run, why it could not, and the fingerprint of its settings.',
    params,
    response: automationPreviewSchema,
    errors,
    validateInput: true,
  },
  'POST /api/automations/:id/enable': {
    summary: 'Turn on what was shown. Not offered yet: 409 `automations_not_available`.',
    params,
    body: z.object({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
    response: automationSchema,
    errors,
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
