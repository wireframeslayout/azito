import { z } from 'zod';
import { apiErrorSchema, okSchema } from '../common';
import { projectLeftBehindSchema, unclosedWindowSchema, unendedConversationSchema } from '../projectDeletion';
import type { RouteDefinition } from '../route';
import { repositoryProviderSchema, windowSchema } from './shapes';

const repositorySchema = z.object({
  id: z.number(),
  name: z.string().nullable(),
  /** null only for a `read` client, when the stored URL cannot be parsed well enough to take its credential out. */
  url: z.string().nullable(),
  provider: repositoryProviderSchema,
  owner: z.string().nullable(),
  repoName: z.string().nullable(),
  hasToken: z.boolean(),
});

/** A `read` client gets the repository URLs without credentials. */
const projectSchema = z.object({
  id: z.number(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  repositoryUrl: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  sidekickPrompt: z.string().nullable(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  defaultUnitId: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  repositories: z.array(repositorySchema),
  windows: z.array(windowSchema),
});

const inputPolicySchema = z.enum(['deny', 'manual-approval', 'allow']);

const projectServerSchema = z.object({
  projectId: z.number(),
  serverName: z.string(),
  workingDirectory: z.string().nullable(),
  branch: z.string().nullable(),
  tmuxSession: z.string(),
  inputPolicy: inputPolicySchema,
  distributeCode: z.boolean(),
  distributionRepositoryId: z.number().nullable(),
  distributionRequired: z.boolean().nullable(),
  distributionPrerequisite: z.object({
    status: z.enum(['not_required', 'ok', 'failed', 'unknown']),
    stage: z.enum(['service_not_wired', 'no_working_dir', 'no_distribution_repository', 'distribution_repository_not_found', 'no_token', 'credential_unreadable', 'identity_unresolvable']).nullable(),
    credentialSource: z.enum(['repository', 'cli']).nullable(),
  }),
  lastDistribution: z.object({ distributedAt: z.string(), bundleType: z.enum(['full', 'incremental']), lastDistributedSha: z.string() }).nullable(),
});

const id = z.object({ id: z.string() });
const serverParams = z.object({ id: z.string(), serverName: z.string() });
const projectFields = { slug: z.string().optional(), description: z.string().optional(), sidekick_prompt: z.string().optional() };
const discoveredSchema = z.object({
  relativePath: z.string(),
  absolutePath: z.string(),
  remotes: z.array(z.object({ name: z.string(), url: z.string(), provider: repositoryProviderSchema, owner: z.string().nullable(), repoName: z.string().nullable(), alreadyRegistered: z.boolean() })),
});

export const projectRouteContract = {
  'GET /api/projects': { summary: 'The projects.', response: z.array(projectSchema) },
  'POST /api/projects': {
    summary: 'Create a project.',
    body: z.object({
      name: z.string(), ...projectFields,
      default_branch: z.string().nullable().optional(), icon: z.string().nullable().optional(), color: z.string().nullable().optional(),
    }),
    response: z.object({ ok: z.literal(true), id: z.number() }),
    errors: { 400: apiErrorSchema, 409: apiErrorSchema, 500: apiErrorSchema },
  },
  'GET /api/projects/:id': { summary: 'One project.', params: id, response: projectSchema, errors: { 404: apiErrorSchema } },
  'PUT /api/projects/:id': {
    summary: 'Change a project; a field left out keeps its value.',
    params: id,
    body: z.object({
      name: z.string().optional(), ...projectFields,
      repository_url: z.string().nullable().optional(), default_branch: z.string().optional(),
      icon: z.string().nullable().optional(), color: z.string().nullable().optional(), default_unit_id: z.number().nullable().optional(),
    }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema, 500: apiErrorSchema },
  },
  'DELETE /api/projects/:id': {
    summary: 'Delete a project once its executions, runs and conversations have stopped; `leftBehind` is what stays on its servers. 409 (deleting nothing) while something has not stopped: `start_not_stopped`, `steps_still_running`, `conversations_still_running`, or `conversations_unreachable` when only a server cannot be reached, which `evenIfUnreachable` deletes past.',
    params: id,
    body: z.object({ evenIfUnreachable: z.boolean().optional() }).optional(),
    response: z.object({ ok: z.literal(true), leftBehind: projectLeftBehindSchema.optional() }),
    errors: { 404: apiErrorSchema, 409: apiErrorSchema.extend({ code: z.string(), conversations: z.array(unendedConversationSchema).optional(), windows: z.array(unclosedWindowSchema).optional() }) },
  },
  'POST /api/projects/:id/repositories': {
    summary: 'Register a repository; the row of the same remote is reused (`reused`).',
    params: id,
    body: z.object({ url: z.string(), name: z.string().optional(), provider: z.string().optional(), owner: z.string().optional(), repo_name: z.string().optional(), token: z.string().optional() }),
    response: z.object({ ok: z.literal(true), id: z.number(), reused: z.boolean() }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'DELETE /api/projects/:id/repositories/:rid': { summary: 'Remove a repository.', params: z.object({ id: z.string(), rid: z.string() }), response: okSchema },
  'PUT /api/projects/:id/repositories/:rid': {
    summary: 'Change a repository without changing its credential.', params: z.object({ id: z.string(), rid: z.string() }),
    body: z.object({ url: z.string().min(1).optional(), name: z.string().optional(), provider: repositoryProviderSchema.optional(), owner: z.string().optional(), repo_name: z.string().optional(), token: z.string().max(4096).optional(), clear_token: z.boolean().optional() })
      .refine((body) => Object.values(body).some((value) => value !== undefined), 'a repository field is required'),
    response: okSchema, errors: { 400: apiErrorSchema, 404: apiErrorSchema }, validateInput: true,
  },
  'POST /api/projects/:id/repositories/bulk': {
    summary: 'Register several repositories.',
    params: id,
    body: z.object({ repositories: z.array(z.object({ url: z.string(), name: z.string().optional(), provider: z.string().optional(), owner: z.string().optional(), repoName: z.string().optional() })) }),
    response: z.object({ added: z.number(), skipped: z.number(), ids: z.array(z.number()) }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'GET /api/projects/:id/servers': {
    summary: "The project's server environments and the state of code distribution to each.",
    params: id,
    response: z.array(projectServerSchema),
    errors: { 404: apiErrorSchema },
  },
  'PUT /api/projects/:id/servers/:serverName': {
    summary: 'Set a server environment of a project; a field left out keeps its value.',
    params: serverParams,
    body: z.object({
      working_directory: z.string().nullable().optional(), branch: z.string().nullable().optional(), tmux_session: z.string().nullable().optional(),
      input_policy: inputPolicySchema.optional(), distribute_code: z.boolean().optional(), distribution_repository_id: z.number().nullable().optional(),
    }).optional(),
    response: z.object({ ok: z.literal(true), sessionCreated: z.boolean() }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'DELETE /api/projects/:id/servers/:serverName': { summary: 'Remove a server environment.', params: serverParams, response: okSchema },
  'GET /api/projects/:id/servers/:serverName/discover-repositories': {
    summary: 'The git repositories found in the working directory.',
    params: serverParams,
    response: z.object({ repositories: z.array(discoveredSchema) }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 502: apiErrorSchema },
  },
  'POST /api/projects/:id/servers/:serverName/clone-local': {
    summary: "Clone a registered repository on the hub's own machine.",
    params: serverParams,
    body: z.object({ repository_id: z.number(), target_directory: z.string(), branch: z.string().optional() }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema, 502: apiErrorSchema },
  },
  'GET /api/projects/:id/secrets': {
    summary: "The names of the project's secrets (never their values).",
    params: id,
    response: z.array(z.object({ id: z.number(), projectId: z.number(), name: z.string(), createdAt: z.string() })),
    errors: { 404: apiErrorSchema },
  },
  'POST /api/projects/:id/secrets': {
    summary: 'Set a secret.',
    params: id,
    body: z.object({ name: z.string(), value: z.string() }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'DELETE /api/projects/:id/secrets/:name': { summary: 'Delete a secret.', params: z.object({ id: z.string(), name: z.string() }), response: okSchema, errors: { 404: apiErrorSchema } },
} satisfies Record<string, RouteDefinition>;
