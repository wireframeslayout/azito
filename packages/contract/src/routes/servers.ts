import { z } from 'zod';
import { apiErrorSchema, okSchema, conversationsRefusalSchema } from '../common';
import type { RouteDefinition } from '../route';
import { hostProfileSchema, muxKindSchema, repositoryProviderSchema } from './shapes';

const name = z.object({ name: z.string() });
const muxRuntimeSchema = z.enum(['system', 'managed']);
const serverTypeSchema = z.enum(['local', 'agent']);

/** A server without its agent token. */
const serverFields = {
  name: z.string(),
  type: serverTypeSchema,
  host: z.string().nullable(),
  hostProfile: hostProfileSchema,
  agentPort: z.number().nullable(),
  agentVersion: z.string().nullable(),
  sshHost: z.string().nullable(),
  defaultMux: muxKindSchema,
  muxRuntime: muxRuntimeSchema,
  sshHostFingerprint: z.string().nullable(),
  isolationIntent: z.boolean(),
  isolationVerifiedAt: z.string().nullable(),
  maxChats: z.number().nullable(),
  createdAt: z.string(),
  hasAgentToken: z.boolean(),
  hubVersion: z.string().nullable(),
};

const muxKindStatusFields = {
  kind: muxKindSchema,
  driverAvailable: z.boolean(),
  caps: z.object({ changeEvents: z.boolean(), agentState: z.boolean(), independentClients: z.boolean(), copyMode: z.boolean() }).nullable(),
  reason: z.string().optional(),
};

const stepSchema = z.object({ step: z.string(), status: z.enum(['running', 'ok', 'error']), message: z.string(), code: z.string().optional(), detail: z.string().optional() });
/** A failed install: the steps run so far, and a code when the failure has one. */
const installFailure = apiErrorSchema.extend({ ok: z.literal(false).optional(), steps: z.array(stepSchema).optional(), detail: z.string().optional() });

const muxItem = z.object({ available: z.boolean(), version: z.string().optional(), detail: z.string().optional() });
const statusResponse = z.object({
  status: z.enum(['online', 'offline', 'error']),
  mux: z.object({ tmux: muxItem.optional(), misao: muxItem.optional() }),
  message: z.string().optional(),
  agentVersion: z.string().optional(),
  hubVersion: z.string().nullable().optional(),
  versionMatch: z.boolean().optional(),
  firewall: z.object({
    state: z.enum(['blocked', 'missing_allow', 'unknown']), blockedBy: z.array(z.string()), commands: z.array(z.string()),
    checkedAt: z.number(), networkCategory: z.string().nullable(),
  }).optional(),
});

/** One thing `install-status` looked for. Which of the fields are there depends on what it is. */
const installItem = z.object({
  installed: z.boolean(),
  version: z.string().optional(),
  detail: z.string().optional(),
  code: z.enum(['installed', 'missing', 'check_failed']).optional(),
  mode: muxRuntimeSchema.optional(),
  optional: z.boolean().optional(),
  outdated: z.boolean().optional(),
  installedVersion: z.string().optional(),
  expectedVersion: z.string().optional(),
  autoUpdate: z.object({ status: z.string(), message: z.string().optional(), at: z.string().optional() }).optional(),
  versionMatch: z.boolean().optional(),
  daemonVersion: z.string().optional(),
  installable: z.boolean().optional(),
  bundledVersion: z.string().optional(),
  updateAvailable: z.boolean().optional(),
});

const discoveredSchema = z.object({
  relativePath: z.string(),
  absolutePath: z.string(),
  remotes: z.array(z.object({ name: z.string(), url: z.string(), provider: repositoryProviderSchema, owner: z.string().nullable(), repoName: z.string().nullable(), alreadyRegistered: z.boolean() })),
});

const connectionFields = {
  type: z.string().optional(), host: z.string().optional(), agentPort: z.number().optional(), agentToken: z.string().optional(),
  muxRuntime: z.string().optional(), defaultMux: z.string().optional(),
};

const locked = { 404: apiErrorSchema, 500: apiErrorSchema };

export const serverRouteContract = {
  'GET /api/servers': {
    summary: 'The servers, with the old names each still answers to.',
    response: z.array(z.object({ ...serverFields, aliases: z.array(z.string()) })),
  },
  'POST /api/servers': {
    summary: 'Register a server; with `autoInstall`, install the agent over SSH first.',
    body: z.object({ name: z.string(), ...connectionFields, autoInstall: z.boolean().optional() }),
    response: z.object({ ok: z.literal(true), type: z.literal('agent').optional(), steps: z.array(stepSchema).optional(), startMethod: z.string().optional(), misaoError: z.string().optional() }),
    errors: { 400: apiErrorSchema, 409: apiErrorSchema, 500: installFailure },
  },
  'GET /api/servers/:name': {
    summary: 'One server and what its mux can do.',
    params: name,
    response: z.object({
      ...serverFields,
      isolationReport: z.string().nullable(),
      isolationCleanupReport: z.string().nullable(),
      mux: z.object({ runtime: muxRuntimeSchema, ...muxKindStatusFields, kinds: z.array(z.object(muxKindStatusFields)).optional() }),
    }),
    errors: { 404: apiErrorSchema },
  },
  'PUT /api/servers/:name': {
    summary: 'Change a server; a field left out keeps its value.',
    params: name,
    body: z.object({ ...connectionFields, type: serverTypeSchema.optional(), sshHost: z.string().optional(), isolationIntent: z.boolean().optional() }),
    response: z.object({ ok: z.literal(true), isolationCleanup: z.enum(['done', 'failed', 'skipped']).optional() }),
    errors: {
      400: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema,
      /** An isolation that cannot be declared yet says how many windows or workspaces are in the way. */
      409: conversationsRefusalSchema.extend({ windowCount: z.number().optional(), sessionCount: z.number().optional() }),
    },
  },
  'PUT /api/servers/:name/max-chats': {
    summary: 'How many chats may run at once on the server (null = unlimited).',
    params: name,
    body: z.object({ maxChats: z.number().int().min(1).max(64).nullable() }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema },
    validateInput: true,
  },
  /** 409: chat conversations there still have work. */
  'DELETE /api/servers/:name': { summary: 'Remove a server.', params: name, response: okSchema, errors: { ...locked, 409: conversationsRefusalSchema } },
  'POST /api/servers/:name/agent/install': {
    summary: 'Install the agent again over SSH.',
    params: name,
    response: z.object({ ok: z.literal(true), steps: z.array(stepSchema), startMethod: z.string().optional(), misaoError: z.string().optional() }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema, 500: installFailure, 501: apiErrorSchema },
  },
  'POST /api/servers/:name/harness/install': {
    summary: 'Install the harness. `azito_url`: where the server reaches the hub.',
    params: name,
    body: z.object({ azito_url: z.string() }),
    response: z.object({ ok: z.literal(true), steps: z.array(stepSchema) }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 500: installFailure, 501: apiErrorSchema },
  },
  'POST /api/servers/:name/isolation/doctor': {
    summary: 'Check that an isolated agent server is isolated.',
    params: name,
    response: z.object({ verified: z.boolean(), checks: z.array(z.object({ id: z.string(), status: z.string(), detail: z.string() })), probedAt: z.string() }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema },
  },
  'GET /api/servers/:name/status': {
    summary: 'Whether the server and its muxes answer.', params: name, response: statusResponse, errors: { 404: apiErrorSchema },
  },
  'GET /api/servers/:name/install-status': {
    summary: 'What is installed on the server. The key of the default mux carries no `optional`.',
    params: name,
    response: z.object({
      tmux: installItem.optional(), misao: installItem.optional(), node: installItem, aztHarness: installItem,
      tailscale: installItem.optional(), agent: installItem.optional(), chromium: installItem.optional(),
    }),
    errors: {
      404: apiErrorSchema,
      503: z.object({ error: z.literal('agent_unreachable'), server: z.string(), reason: z.string(), status: z.literal('offline'), code: z.string().optional(), detail: z.string().optional() }),
    },
  },
  'POST /api/servers/:name/install-tmux': {
    summary: 'Install the managed tmux.', params: name, response: z.object({ ok: z.literal(true), version: z.string().optional() }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema, 501: apiErrorSchema },
  },
  'POST /api/servers/:name/install-browser-runtime': {
    summary: 'Install Chromium for the shared browser.', params: name,
    response: z.object({ ok: z.literal(true), chromiumVersion: z.string().optional(), fontInstalled: z.boolean().optional(), warning: z.string().optional() }),
    errors: { 404: apiErrorSchema, 500: apiErrorSchema.extend({ warning: z.string().optional() }) },
  },
  'POST /api/servers/:name/apply-tmux-config': {
    summary: 'Apply the recommended tmux settings.', params: name, response: z.object({ ok: z.literal(true), applied: z.literal(true) }),
    errors: { 404: apiErrorSchema, 501: apiErrorSchema },
  },
  'GET /api/servers/:name/branches': {
    summary: "Branch names (20 at most) of the project's working directory, or of `working_directory`.",
    params: name,
    query: z.object({ q: z.string().optional(), project_id: z.string().optional(), working_directory: z.string().optional() }),
    response: z.object({ branches: z.array(z.string()) }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'GET /api/servers/:name/discover-repositories': {
    summary: 'The git repositories under a path of the server (before a project exists).',
    params: name,
    query: z.object({ path: z.string() }),
    response: z.object({ exists: z.boolean(), isGitRepository: z.boolean(), repositories: z.array(discoveredSchema) }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 501: apiErrorSchema, 502: apiErrorSchema },
  },
  'GET /api/servers/:name/editor-uri': {
    summary: 'A URI that opens the folder of a file in an editor over SSH.',
    params: name,
    query: z.object({ path: z.string(), editor: z.string() }),
    response: z.object({ uri: z.string() }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'GET /api/server-info/base-urls': {
    summary: 'Addresses a server can reach the hub at.',
    response: z.object({ candidates: z.array(z.object({ label: z.string(), url: z.string() })) }),
  },
  'DELETE /api/servers/:name/ssh-fingerprint': { summary: 'Forget the pinned SSH host key.', params: name, response: okSchema, errors: { 404: apiErrorSchema } },
} satisfies Record<string, RouteDefinition>;
