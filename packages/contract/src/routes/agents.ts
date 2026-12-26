import { z } from 'zod';
import { apiErrorSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';

const providerType = z.string();
/** A provider as listed: its key is masked. */
const providerSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: providerType,
  apiKey: z.string().nullable(),
  baseUrl: z.string().nullable(),
  createdAt: z.string(),
});
const modelSchema = z.object({ id: z.string(), label: z.string() });
const agentSchema = z.object({
  type: z.string(),
  label: z.string(),
  kind: z.literal('cli'),
  launchable: z.boolean(),
  contexts: z.array(z.enum(['worker', 'subagent'])),
  models: z.array(modelSchema),
  headlessCommand: z.string().nullable(),
  /** The line a window the user adds starts with; null for an agent that cannot be launched. */
  launchCommand: z.string().nullable(),
});

/** Request bodies are snake_case. */
const providerFields = { api_key: z.string().nullable().optional(), base_url: z.string().nullable().optional() };
const id = z.object({ id: z.string() });
const type = z.object({ type: z.string() });

export const agentRouteContract = {
  'GET /api/providers': { summary: 'The model providers, keys masked.', response: z.array(providerSchema) },
  'POST /api/providers': {
    summary: 'Register a model provider.',
    body: z.object({ id: z.string(), name: z.string(), type: providerType, ...providerFields }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 409: apiErrorSchema, 500: apiErrorSchema },
  },
  'PUT /api/providers/:id': {
    summary: 'Change a provider; a field left out keeps its value. A new base_url needs the key again.',
    params: id,
    body: z.object({ name: z.string().optional(), type: providerType.optional(), ...providerFields }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema },
  },
  'DELETE /api/providers/:id': { summary: 'Remove a provider.', params: id, response: okSchema, errors: { 404: apiErrorSchema } },
  'POST /api/providers/:id/test': {
    summary: 'Ask the provider for one short answer.',
    params: id,
    response: z.object({ valid: z.boolean(), response: z.string().optional(), error: z.string().optional() }),
    errors: { 404: apiErrorSchema },
  },
  'GET /api/providers/models/:type': { summary: 'The models of a provider type.', params: type, response: z.array(modelSchema) },
  'GET /api/agents': {
    summary: 'The coding agents; `context` narrows to those usable as `worker` or `subagent`.',
    query: z.object({ context: z.string().optional() }),
    response: z.array(agentSchema),
  },
  'GET /api/workers/types': { summary: 'The agent types a task worker can be.', response: z.array(z.string()) },
  'GET /api/workers/models/:type': { summary: 'The models of an agent type.', params: type, response: z.array(modelSchema) },
  'POST /api/agent-signals': {
    summary: "A worker's report of its turn (azitoctl). The turn token in the body is the proof.",
    body: z.object({
      turnToken: z.string(),
      type: z.enum(['complete', 'questions', 'fail', 'progress']),
      summary: z.string().optional(),
      output: z.string().optional(),
      testFailed: z.boolean().optional(),
      questions: z.array(z.unknown()).optional(),
      reason: z.string().optional(),
    }),
    response: z.object({ ok: z.literal(true), duplicate: z.literal(true).optional() }),
    errors: { 400: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
