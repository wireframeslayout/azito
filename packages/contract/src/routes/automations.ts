import { z } from 'zod';
import { keptWorktreeSchema } from '../keptWorktree';
import { apiErrorSchema, invalidRequestSchema, okSchema } from '../common';
import { EFFORTS, EXECUTION_HARNESSES, PERMISSION_MODES } from '../executionSettings';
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
/** A user of the repository's service, told by its number: a name can be given up and taken by another. */
const authorIdentity = z.object({
  provider: z.enum(['github', 'gitlab']),
  host: z.string().min(1).max(253),
  userId: z.number().int().positive(),
  kind: z.enum(['user', 'bot']),
  /** As it read when the author was chosen; shown, never compared. */
  login: z.string().min(1).max(100),
});
/** One to be looked up, by the name it has now. */
const authorName = z.object({ login: z.string().trim().min(1).max(100) });

const issuesTarget = z.object({
  kind: z.literal('issues'),
  repositoryId: z.number().int().positive(),
  /** Empty: every issue, which a public repository cannot be asked for. */
  labels: z.array(z.string().trim().min(1).max(100).regex(/^[^,]+$/)).max(20),
  /** Authors whose issues start without a person's approval. */
  allowedAuthors: z.array(authorIdentity).max(100),
});
/** As it is sent: an author already chosen comes back as it was given, a new one by name alone. */
const issuesTargetBody = issuesTarget.extend({
  allowedAuthors: z.array(z.union([authorIdentity.strict(), authorName.strict()])).max(100),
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
  target: z.discriminatedUnion('kind', [fixedTarget.strict(), issuesTargetBody.strict()]),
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

const repositorySchema = z.object({
  id: z.number(),
  provider: z.string(),
  url: z.string().nullable(),
  owner: z.string().nullable(),
  repoName: z.string().nullable(),
  /** The start of a digest of the token: it changes when the key is replaced. */
  tokenSummary: z.string(),
});

/** What the fingerprint is made of, as far as it can be shown. */
const contentsSchema = z.object({
  workflow: z.object({ name: z.string(), label: z.string(), layer: z.enum(['builtin', 'global', 'project']) }),
  /** Each step as a run would keep it. */
  steps: z.array(z.record(z.string(), z.unknown())),
  skills: z.array(z.object({
    name: z.string(),
    layer: z.string(),
    body: z.string(),
    files: z.array(z.object({ path: z.string(), bytes: z.number(), sha256: z.string(), executable: z.boolean() })),
  })),
  modules: z.array(z.object({ name: z.string(), body: z.string() })),
  /** The values of the extra arguments are not shown: they may hold keys. */
  profiles: z.array(z.object({
    name: z.string(),
    harness: z.enum(EXECUTION_HARNESSES),
    model: z.string().nullable(),
    effort: z.enum(EFFORTS).nullable(),
    permissionMode: z.enum(PERMISSION_MODES),
    extraArgsCount: z.number(),
  })),
  /** What the project adds to every instruction. */
  projectInstructions: z.string().nullable(),
  /** The values are not shown. */
  secretNames: z.array(z.string()),
  /** The server and the project's registration on it. */
  server: z.object({
    name: z.string().nullable(),
    workingDirectory: z.string().nullable(),
    branch: z.string().nullable(),
    type: z.string().nullable(),
    host: z.string().nullable(),
    agentPort: z.number().nullable(),
    sshHost: z.string().nullable(),
    isolationIntent: z.boolean(),
    distributeCode: z.boolean(),
    distributionRepositoryId: z.number().nullable(),
  }),
  selfReviewMaxAttempts: z.number().nullable(),
  repository: repositorySchema.nullable(),
});

const workflowViewSchema = z.object({ name: z.string(), label: z.string(), layer: z.enum(['builtin', 'global', 'project']) }).nullable();

const approvedSchema = z.object({
  at: z.string(),
  workflow: workflowViewSchema,
  steps: z.array(stepViewSchema),
  target: targetViewSchema,
  issueRepository: repositorySchema.nullable(),
  contents: contentsSchema.nullable(),
});

export const automationPreviewSchema = z.object({
  automation: automationSchema,
  /** Of the settings and everything a run is made of but what differs from run to run. Null while there are problems. */
  fingerprint: z.string().nullable(),
  workflow: workflowViewSchema,
  steps: z.array(stepViewSchema),
  target: targetViewSchema,
  /** The repository whose issues are read. */
  issueRepository: repositorySchema.nullable(),
  /** Null when not all of what a run is made of could be read. */
  contents: contentsSchema.nullable(),
  /**
   * Of an automation over issues, from `POST /api/automations/:id/preview` alone: the open issues that bear the labels, and
   * those of them nothing was made of, which turning on with `includeExisting` takes. Null when they cannot be read.
   */
  issues: z.object({
    matching: z.number(),
    unhandled: z.number(),
    overLimit: z.boolean(),
    /** Of the unhandled, those that would start without a person's approval. */
    unattended: z.object({
      count: z.number(),
      authors: z.array(z.object({ userId: z.number(), login: z.string(), count: z.number() })),
      /** Of the allowed authors but not looked at: there were too many, or looking took too long. */
      unchecked: z.number(),
      /** The service does not show every move: one from a project the key cannot read goes unnoticed (GitLab). */
      movesPartlyHidden: z.boolean(),
    }),
  }).nullable().optional(),
  /** What was shown when it was last turned on; kept when the hub turned it off, to be compared with. */
  approved: approvedSchema.nullable(),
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
export type AutomationFireView = z.infer<typeof automationFireSchema>;
export type AutomationTrialPreview = z.infer<typeof trialPreviewSchema>;
export type AutomationTrialStart = z.infer<typeof trialStartSchema>;

const requestText = z.string().trim().min(1).max(100_000);

export const automationFireSchema = z.object({
  id: z.number(),
  /** Counted within the automation; the subthread of the fire is `<name> #<number>`. */
  number: z.number(),
  kind: z.enum(['due', 'trial']),
  /** What made it: a scheduled time, an issue the watch found, a person who tried, or one who had a fire run again. */
  trigger: z.enum(['schedule', 'issue', 'trial', 'rerun']),
  state: z.enum(['waiting_approval', 'reserved', 'started', 'ended', 'skipped', 'failed', 'cancelled']),
  /** How an ended fire's run came out. */
  outcome: z.enum(['completed', 'stopped']).nullable(),
  /** A code; `reasonDetail` says it in words where there are any. */
  reason: z.string().nullable(),
  reasonDetail: z.string().nullable(),
  childThreadId: z.number().nullable(),
  /** What became of that subthread; null when none was made. */
  childThread: z.enum(['open', 'archived', 'gone']).nullable(),
  runId: z.number().nullable(),
  cancelRequested: z.boolean(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
  /** Of a fire of an issue. */
  issue: z.object({ number: z.number(), title: z.string(), author: z.string().nullable() }).nullable(),
  /** Set for a fire started, or to be started, without a person's approval because of who wrote the issue. */
  unattendedAuthor: z.string().nullable(),
  /** The fire a person had run again. */
  rerunOf: z.number().nullable(),
  /**
   * What the hub did with the worktree of a fire that ended with its run done: removed it as it held nothing, or kept it for
   * `code`. Null while that is not known, and for a fire whose worktree it does not clear.
   */
  worktree: z.discriminatedUnion('state', [
    z.object({ state: z.literal('removed') }),
    z.object({ state: z.literal('kept'), code: keptWorktreeSchema.shape.code, detail: z.string().nullable() }),
  ]).nullable(),
});

const trialPreviewSchema = automationPreviewSchema.pick({ automation: true, workflow: true, steps: true, target: true, issueRepository: true, contents: true, problems: true }).extend({
  /** The number the fire would get. */
  number: z.number(),
  /** Of the run, with its title and request. Null while there are problems. */
  fingerprint: z.string().nullable(),
  /** The issue as it reads now, where one is tried: `text` is what the run is given. */
  issue: z.object({
    number: z.number(),
    title: z.string(),
    author: z.string().nullable(),
    url: z.string().nullable(),
    text: z.string(),
    /** What would keep it from being taken on its own. */
    notes: z.array(z.enum(['closed', 'label_missing'])),
  }).nullable(),
});

/** At most one is said; with none it is the fixed request of the automation. */
const trialSubject = {
  request: requestText.optional(),
  /** The number of an issue of an automation over issues. */
  issue: z.number().int().positive().optional(),
  /** An ended fire of an issue: that issue is run again, on what it says now. */
  rerunOf: z.number().int().positive().optional(),
};

const trialStartSchema = z.object({
  ...trialSubject,
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  /** The same ID again answers with the fire it made. */
  requestId: z.string().uuid(),
}).strict();

const fireParams = z.object({ id: idText, fireId: idText });

/** `code` of each field says why in a way a screen can put into its own words. */
const errorSchema = apiErrorSchema.extend({
  code: z.string().optional(),
  fields: z.array(z.object({ field: z.string(), code: z.string(), message: z.string(), value: z.string().optional() })).optional(),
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
  'POST /api/automations/next-runs': {
    summary: 'The next three times a schedule would come, as the hub reckons them in its time zone.',
    body: scheduleTrigger.strict(),
    response: z.object({ times: z.array(z.string()) }),
    errors: { 400: z.union([invalidRequestSchema, errorSchema]) },
    validateInput: true,
  },
  'GET /api/automations/repository-check': {
    summary: 'Whether a repository of a project is public, which an automation that names no label cannot read. Null: it cannot be read.',
    query: z.object({ projectId: idText, repositoryId: idText }),
    response: z.object({ public: z.boolean().nullable() }),
    errors: { 400: invalidRequestSchema, 404: errorSchema },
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
    summary: 'Delete an automation. Its thread and what was made there stay. With fires at work, say whether to stop them first or keep them going.',
    params,
    query: z.object({ running: z.enum(['stop', 'keep']).optional() }),
    response: okSchema,
    // With `automation_has_running`: the fires at work. With `steps_still_running` nothing is deleted.
    errors: { ...errors, 409: errorSchema.extend({ fires: z.array(automationFireSchema).optional() }), 503: errorSchema },
    validateInput: true,
  },
  'POST /api/automations/:id/trial/preview': {
    summary: 'What trying the automation once would run, why it could not, and the fingerprint of that run.',
    params,
    body: z.object(trialSubject).strict(),
    response: trialPreviewSchema,
    // With `issue_has_open_fire`: the fire that has not ended.
    errors: { ...errors, 409: errorSchema.extend({ fire: automationFireSchema.optional() }) },
    validateInput: true,
  },
  'POST /api/automations/:id/trial': {
    summary: 'Try the automation once, on what was shown. 409 `workflow_changed` carries what would run now.',
    params,
    body: trialStartSchema,
    status: 201,
    response: z.object({ fire: automationFireSchema }),
    errors: { ...errors, 409: errorSchema.extend({ preview: trialPreviewSchema.optional(), fire: automationFireSchema.optional() }) },
    validateInput: true,
  },
  'GET /api/automations/:id/fires': {
    summary: 'The fires of an automation, newest first. `before` is the `nextBefore` of the page before.',
    params,
    query: z.object({ limit: z.string().regex(/^([1-9]|[1-9][0-9]|100)$/).optional(), before: idText.optional() }),
    // `worktreesLeft`: the folders of fires that are over that are not seen to be gone.
    response: z.object({ fires: z.array(automationFireSchema), nextBefore: z.number().nullable(), worktreesLeft: z.number() }),
    errors,
    validateInput: true,
  },
  'POST /api/automations/:id/fires/:fireId/cancel': {
    summary: 'Cancel a fire: one with no run never starts, a run is stopped. 409 `steps_still_running` while not seen to have stopped.',
    params: fireParams,
    // The state the person was shown: where the fire is in another, nothing is done and 409 `fire_changed` carries it.
    query: z.object({ state: automationFireSchema.shape.state.optional() }),
    response: z.object({ fire: automationFireSchema }),
    errors: { ...errors, 409: errorSchema.extend({ fire: automationFireSchema.optional() }), 503: errorSchema },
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
    summary: 'Turn on what was shown. 409 `settings_changed` carries what would run now. Over issues, those open now are left '
      + 'out unless `includeExisting` is true.',
    params,
    body: z.object({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/), includeExisting: z.boolean().optional() }).strict(),
    response: automationSchema,
    errors: { ...errors, 409: errorSchema.extend({ current: automationPreviewSchema.optional() }) },
    validateInput: true,
  },
  'POST /api/automations/:id/disable': {
    summary: 'Turn off. Fires with no run never start; runs at work go on unless `running` is `stop`. 409 `steps_still_running` leaves it off.',
    params,
    body: z.object({ running: z.enum(['stop', 'keep']).optional() }).strict(),
    // With how many runs are still at work once it is off.
    response: automationSchema.extend({ running: z.number().int().nonnegative() }),
    errors: { ...errors, 503: errorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
