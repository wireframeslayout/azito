import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

const channelSchema = z.enum(['stable', 'rc']);
const deployModeSchema = z.enum(['systemd', 'launchd', 'taskscheduler', 'source']);

const updateStatusSchema = z.object({
  status: z.enum(['up-to-date', 'checking', 'update-available', 'check-failed', 'confirming', 'running', 'restarting', 'success', 'failed', 'disabled', 'blocked', 'no-asset']),
  currentVersion: z.string().nullable(),
  currentCommit: z.string().nullable(),
  latestVersion: z.string().nullable(),
  latestCommit: z.string().nullable(),
  latestDate: z.string().nullable(),
  commits: z.array(z.object({ sha: z.string(), message: z.string() })),
  commitsBehind: z.number(),
  repo: z.string().nullable(),
  deployMode: deployModeSchema,
  runningTasks: z.number(),
  disabledReason: z.string().nullable(),
  channel: channelSchema,
  missingAsset: z.string().nullable(),
  diagnosticsEnabled: z.boolean(),
  checkError: z.object({ code: z.literal('github_rate_limited'), retryAt: z.string().nullable() }).optional(),
});

const updateStepSchema = z.enum(['download', 'verify', 'extract', 'smoke-test', 'switch', 'restart', 'health-check']);

const updateProgressSchema = z.object({
  state: z.object({
    status: z.enum(['running', 'success', 'failed']),
    step: updateStepSchema,
    fromVersion: z.string(),
    toVersion: z.string(),
    startedAt: z.string(),
    completedAt: z.string().optional(),
    error: z.string().optional(),
    note: z.string().optional(),
    steps: z.array(z.object({ step: updateStepSchema, status: z.enum(['running', 'ok', 'error']), message: z.string() })),
  }).nullable(),
  log: z.array(z.string()),
  logPath: z.string(),
});

const activeWorkSchema = z.object({
  kind: z.enum(['thread', 'workflow', 'batch']),
  threadId: z.number(),
  title: z.string(),
  status: z.enum(['running', 'in_progress', 'phase_review', 'waiting_input']),
  parentThreadId: z.number().optional(),
  subThreadIds: z.array(z.number()),
});

const versionSchema = z.object({
  version: z.string(),
  publishedAt: z.string(),
  prerelease: z.boolean(),
  relation: z.enum(['newer', 'same', 'older']),
});

const misaoStatusSchema = z.object({
  managed: z.boolean(),
  unmanagedReason: z.enum(['source_install', 'no_bundled_misao', 'unsupported_platform', 'invalid_prefix']).optional(),
  unmanagedDetail: z.string().optional(),
  serviceManager: z.enum(['systemd', 'launchd', 'taskscheduler']).optional(),
  serviceInstalled: z.boolean(),
  windowsTaskOwner: z.enum(['none', 'hub', 'other', 'unknown']).optional(),
  windowsTaskRunning: z.boolean().optional(),
  otherInstall: z.object({ registered: z.string().optional(), own: z.string() }).optional(),
  serviceState: z.enum(['active', 'inactive', 'failed', 'unknown']).optional(),
  serviceDomain: z.enum(['gui', 'user']).optional(),
  serviceDuplicateLoad: z.boolean().optional(),
  bundledVersion: z.string().optional(),
  installedVersion: z.string().optional(),
  daemon: z.object({ reachable: z.boolean(), version: z.string().optional(), protocolVersion: z.string().optional(), detail: z.string().optional() }),
  socketPath: z.string().optional(),
  socketSetting: z.enum(['unset', 'managed', 'custom']),
  needsHubRestart: z.boolean(),
  updateAvailable: z.boolean(),
});

/** A refused misao operation: `{ error, code }`, the status by the code. */
const misaoRefusals = { 400: apiErrorSchema, 409: apiErrorSchema, 502: apiErrorSchema };

export const systemRouteContract = {
  'GET /api/system/update/status': { summary: 'Whether a newer release exists, and whether this hub can update itself.', response: updateStatusSchema },
  'POST /api/system/update': {
    summary: 'Start the self-update, to `version` or to the latest release.',
    body: z.object({ version: z.string().optional() }).optional(),
    status: 202,
    response: z.object({ started: z.literal(true) }),
    errors: { 400: apiErrorSchema, 409: apiErrorSchema.extend({ code: z.string().optional(), retryAt: z.string().nullable().optional(), activeWork: z.array(activeWorkSchema).optional() }) },
  },
  'GET /api/system/update/progress': { summary: 'The running or last update run and its log.', response: updateProgressSchema },
  'GET /api/system/update/channel': { summary: 'The release channel.', response: z.object({ channel: channelSchema }) },
  'PUT /api/system/update/channel': {
    summary: 'Change the release channel.',
    body: z.object({ channel: channelSchema }),
    response: z.object({ channel: channelSchema }),
    errors: { 400: apiErrorSchema },
  },
  'GET /api/system/update/versions': { summary: 'The releases that can be installed.', response: z.object({ versions: z.array(versionSchema), checkError: z.object({ code: z.literal('github_rate_limited'), retryAt: z.string().nullable() }).optional() }) },
  'GET /api/system/misao': { summary: "The hub's own misao service.", response: misaoStatusSchema },
  'POST /api/system/misao/install': {
    summary: 'Install the misao service. Operator only.',
    body: z.object({ replaceSocketSetting: z.boolean().optional() }).optional(),
    response: misaoStatusSchema,
    errors: misaoRefusals,
  },
  'POST /api/system/misao/start': { summary: 'Start the misao service. Operator only.', response: misaoStatusSchema, errors: misaoRefusals },
  'POST /api/system/misao/update': {
    summary: 'Switch misao to the bundled release; every pane closes, so `closeAllPanes: true` must be sent. Operator only.',
    body: z.object({ closeAllPanes: z.literal(true) }),
    response: misaoStatusSchema,
    errors: misaoRefusals,
  },
} satisfies Record<string, RouteDefinition>;
