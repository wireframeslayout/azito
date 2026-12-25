import { z } from 'zod';
import { apiErrorSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';

const metaFields = {
  name: z.string(),
  description: z.string(),
  tags: z.array(z.string()),
  isDefault: z.boolean(),
  layer: z.enum(['builtin', 'user']),
  overridesBuiltin: z.boolean(),
  dir: z.string(),
  hasScripts: z.boolean(),
  hasReferences: z.boolean(),
};

const unitTypeSchema = z.object({
  name: z.string(),
  label: z.string(),
  description: z.string().optional(),
  phases: z.array(z.object({
    name: z.string(),
    label: z.string(),
    tags: z.array(z.string()),
    questions: z.boolean(),
    testFailed: z.boolean(),
    planApproval: z.boolean(),
    selfReviewRetry: z.boolean(),
    testFailedRollbackTo: z.string().optional(),
    pushVerify: z.boolean(),
    subagentRole: z.enum(['implement', 'review']).optional(),
    skillCommand: z.string().optional(),
    defaultSidekick: z.string().optional(),
    stillWorkingLimit: z.number().optional(),
  })),
});

const editableFields = {
  tags: z.array(z.string()).optional(),
  /** Old form of `tags`, used when `tags` is left out. */
  phase: z.string().optional(),
  isDefault: z.boolean().optional(),
  body: z.string().optional(),
  scripts: z.array(z.object({ filename: z.string(), content: z.string() })).optional(),
};

const name = z.object({ name: z.string() });

export const sidekickRouteContract = {
  'GET /api/sidekicks': {
    summary: 'The Sidekick packages without their bodies. A task sees those of its Unit.',
    response: z.array(z.object(metaFields)),
    access: { classes: ['task'], operation: 'sidekicks.list' },
  },
  'GET /api/sidekicks/:name': {
    summary: 'One package with its body; `render=1` answers the expanded prompt (of the task, with `task_id`).',
    params: name,
    query: z.object({ render: z.string().optional(), task_id: z.string().optional() }),
    response: z.union([z.object({ ...metaFields, body: z.string() }), z.object({ name: z.string(), tags: z.array(z.string()), prompt: z.string() })]),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema },
    access: { classes: ['task'], operation: 'sidekicks.render', conditional: true },
  },
  'POST /api/sidekicks': {
    summary: 'Create a package in the user layer.',
    body: z.object({ name: z.string(), description: z.string(), ...editableFields }),
    status: 201,
    response: z.object({ ok: z.literal(true), name: z.string() }),
    errors: { 400: apiErrorSchema },
  },
  'PUT /api/sidekicks/:name': {
    summary: 'Change a package (a builtin one is copied to the user layer first).',
    params: name,
    body: z.object({ description: z.string().optional(), ...editableFields }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'DELETE /api/sidekicks/:name': {
    summary: 'Delete the user layer copy of a package.',
    params: name,
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'GET /api/unit-types': { summary: 'The UnitTypes.', response: z.array(unitTypeSchema), clientRead: true },
} satisfies Record<string, RouteDefinition>;
