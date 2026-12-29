import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema, okSchema } from '../common';
import { EFFORTS, EXECUTION_HARNESSES, MODEL_PATTERN, PERMISSION_MODES } from '../executionSettings';
import type { RouteDefinition } from '../route';

// Execution profiles: named AI launch settings (harness, model, effort, permission mode, extra arguments).
// Operator only (the server's preHandler, operatorAlways), so no `access` line here.

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const EXTRA_ARG_MAX_LENGTH = 1000;
const EXTRA_ARGS_MAX_COUNT = 32;

const profileName = z.string().max(64).regex(NAME_PATTERN);

const labelInput = z.string().refine((value) => {
  if (/[\r\n\0]/.test(value)) return false;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= 200;
}, { message: 'must be 1-200 characters on one line after trimming' });

const modelInput = z.string().refine((value) => {
  const trimmed = value.trim();
  return trimmed === '' || MODEL_PATTERN.test(trimmed);
}, { message: 'must be a model name' });

const extraArgSchema = z.string()
  .max(EXTRA_ARG_MAX_LENGTH)
  .refine((value) => !/[\r\n\0]/.test(value), { message: 'must not contain a newline or NUL' });

const extraArgsSchema = z.array(extraArgSchema).max(EXTRA_ARGS_MAX_COUNT);

const effortInput = z.union([z.enum(EFFORTS), z.literal('')]);

export const executionProfileSchema = z.object({
  id: z.number(),
  name: z.string(),
  label: z.string(),
  harness: z.enum(EXECUTION_HARNESSES),
  model: z.string().nullable(),
  effort: z.enum(EFFORTS).nullable(),
  permissionMode: z.enum(PERMISSION_MODES),
  extraArgs: z.array(z.string()),
  sourceUnitId: z.number().nullable(),
  rev: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const createProfileBody = z.strictObject({
  name: profileName,
  label: labelInput,
  harness: z.enum(EXECUTION_HARNESSES),
  model: modelInput.nullable().optional(),
  effort: effortInput.nullable().optional(),
  permissionMode: z.enum(PERMISSION_MODES),
  extraArgs: extraArgsSchema.optional(),
});

const updateProfileBody = z.strictObject({
  id: z.number().int().min(1),
  rev: z.number().int().min(1),
  label: labelInput.optional(),
  harness: z.enum(EXECUTION_HARNESSES).optional(),
  model: modelInput.nullable().optional(),
  effort: effortInput.nullable().optional(),
  permissionMode: z.enum(PERMISSION_MODES).optional(),
  extraArgs: extraArgsSchema.optional(),
});

const params = z.object({ name: profileName });

/** A refusal of the service names the refused argument (never its value) and why. */
const refusalSchema = apiErrorSchema.extend({
  argument: z.string().optional(),
  reason: z.string().optional(),
});

const staleSchema = apiErrorSchema.extend({
  code: z.literal('stale'),
  current: executionProfileSchema,
});

const badRequest = z.union([invalidRequestSchema, refusalSchema]);
const conflict = z.union([staleSchema, refusalSchema]);

export const profileRouteContract = {
  'GET /api/execution-profiles': {
    summary: 'The execution profiles.',
    response: z.array(executionProfileSchema),
    validateInput: true,
  },
  'POST /api/execution-profiles': {
    summary: 'Create an execution profile. The name cannot be changed after it is created.',
    body: createProfileBody,
    status: 201,
    response: executionProfileSchema,
    errors: { 400: badRequest, 409: refusalSchema },
    validateInput: true,
  },
  'PUT /api/execution-profiles/:name': {
    summary: 'Change an execution profile; a field left out keeps its value. The name cannot change. `rev` must match the current one.',
    params,
    body: updateProfileBody,
    response: executionProfileSchema,
    errors: { 400: badRequest, 404: refusalSchema, 409: conflict },
    validateInput: true,
  },
  'DELETE /api/execution-profiles/:name': {
    summary: 'Delete an execution profile. It is deleted even when a workflow refers to it.',
    params,
    response: okSchema,
    errors: { 404: refusalSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
