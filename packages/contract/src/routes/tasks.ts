import { unclosedWindowSchema } from '../projectDeletion';
import { z } from 'zod';
import { automationFireSchema } from './automations';
import { activeConversationSchema, archiveThreadBodySchema, apiErrorSchema, okSchema, batchOwnerShape, runEngineErrorCodeSchema, startOutdatedErrorCodeSchema, threadArchiveErrorCodeSchema, projectClosingErrorCodeSchema } from '../common';
import { keptWorktreeSchema } from '../keptWorktree';
import type { RouteDefinition } from '../route';
import { windowSchema } from './shapes';

export const taskStatusSchema = z.enum(['open', 'running', 'phase_review', 'pending_approval', 'waiting_input', 'review', 'in_progress', 'done', 'failed', 'archived']);
export type TaskStatus = z.infer<typeof taskStatusSchema>;
const pendingOperationSchema = z.enum(['execute', 'resume', 'resume_await_answer', 'resume_await_plan_review', 'follow_up', 'restore', 'respawn', 'recover_session_legacy']);
const subagentSchema = z.object({ enabled: z.boolean(), provider: z.string(), model: z.string() });
const inputPolicy = z.enum(['deny', 'manual-approval', 'allow']);

/** The documents of a task, which the list leaves out. */
const documents = {
  planMarkdown: z.string().nullable(),
  description: z.string().nullable(),
  summaryJson: z.string().nullable(),
  changedFiles: z.string().nullable(),
};

const taskFields = {
  id: z.number(),
  projectId: z.number(),
  unitId: z.number().nullable(),
  serverName: z.string().nullable(),
  title: z.string(),
  status: taskStatusSchema,
  currentPhase: z.string().nullable(),
  selfReviewCount: z.number(),
  priority: z.number(),
  tmuxWindow: z.string().nullable(),
  selfReviewMaxAttempts: z.number().nullable(),
  requirePlanApproval: z.boolean(),
  source: z.enum(['local', 'github', 'gitlab']),
  sourceRef: z.string().nullable(),
  inputTrust: z.enum(['trusted', 'untrusted']),
  createdByKind: z.enum(['operator', 'task', 'trigger', 'system']),
  createdById: z.number().nullable(),
  createdViaGeneration: z.number().nullable(),
  executionApprovedFingerprintHash: z.string().nullable(),
  pendingOperation: pendingOperationSchema.nullable(),
  pendingOperationWindowId: z.number().nullable(),
  pendingOperationPriorStatus: taskStatusSchema.nullable(),
  pendingFollowUpBody: z.string().nullable(),
  pendingFollowUpPhases: z.string().nullable(),
  worktreePath: z.string().nullable(),
  worktreeBranch: z.string().nullable(),
  baseBranch: z.string().nullable(),
  targetBranch: z.string().nullable(),
  skipPr: z.boolean(),
  workingDirectory: z.string().nullable(),
  branch: z.string().nullable(),
  pendingQuestions: z.string().nullable(),
  prUrl: z.string().nullable(),
  distributionRepositoryId: z.number().nullable().optional(),
  agentSessionId: z.string().nullable(),
  sleepAfterPush: z.boolean().nullable(),
  reviewSubagent: subagentSchema.nullable().optional(),
  implementSubagent: subagentSchema.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
};

const listItemSchema = z.object({ ...taskFields, windows: z.array(windowSchema) });
const taskDetailSchema = z.object({
  ...taskFields,
  ...documents,
  windows: z.array(windowSchema),
  /** Null when it cannot be told (no window, or its mux is not reachable). */
  paneAlive: z.boolean().nullable(),
  unitType: z.object({ name: z.string(), phases: z.array(z.object({ name: z.string(), label: z.string() })) }).nullable(),
});

const logSchema = z.object({
  id: z.number(),
  taskId: z.number().nullable(),
  unitId: z.number(),
  type: z.enum(['llm_request', 'llm_response', 'command', 'output', 'status_change', 'user_comment']),
  content: z.string(),
  createdAt: z.string(),
});

/** What the approver of an untrusted task is shown; `fingerprint` goes back with the approval. */
export const approvalSchema = z.object({
  taskId: z.number(),
  title: z.string(),
  description: z.string().nullable(),
  inputTrust: z.enum(['trusted', 'untrusted']),
  pendingOperation: pendingOperationSchema.nullable(),
  inputPolicy: inputPolicy.nullable(),
  allowDegradedReason: z.enum(['not_isolated', 'verification_missing', 'verification_expired', 'scoped_auth_disabled', 'verification_failed']).nullable(),
  fingerprint: z.string(),
  execution: z.object({
    unitId: z.number().nullable(),
    unitName: z.string().nullable(),
    serverName: z.string().nullable(),
    workingDirectory: z.string().nullable(),
    branches: z.object({ base: z.string().nullable(), target: z.string(), work: z.string() }),
    phases: z.array(z.object({ phase: z.string(), sidekickName: z.string().nullable() })),
    repository: z.object({
      id: z.number(), provider: z.string(), url: z.string(), owner: z.string().nullable(), repoName: z.string().nullable(), tokenDigest: z.string(),
    }).nullable(),
    isolationIntent: z.boolean(),
    baseBranchUnresolvable: z.boolean(),
  }),
  secretNames: z.array(z.string()),
  pendingFollowUpPreview: z.string().nullable(),
  pendingFollowUpPhases: z.array(z.string()).nullable(),
});

/** Request bodies are snake_case. */
const taskBodyFields = {
  unit_id: z.number().nullable().optional(),
  server_name: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  priority: z.number().optional(),
  tmux_window: z.string().nullable().optional(),
  self_review_max_attempts: z.number().nullable().optional(),
  require_plan_approval: z.boolean().optional(),
  base_branch: z.string().nullable().optional(),
  target_branch: z.string().nullable().optional(),
  skip_pr: z.boolean().optional(),
  working_directory: z.string().nullable().optional(),
  branch: z.string().nullable().optional(),
  changed_files: z.string().nullable().optional(),
  pr_url: z.string().nullable().optional(),
  source: z.enum(['local', 'github', 'gitlab']).optional(),
  source_ref: z.string().nullable().optional(),
  review_subagent: subagentSchema.nullable().optional(),
  implement_subagent: subagentSchema.nullable().optional(),
  sleep_after_push: z.boolean().nullable().optional(),
};

const id = z.object({ id: z.string() });
const notFound = { 404: apiErrorSchema };
/** The execution gate: 409 while an approval is wanted, 403 when the input is refused. */
const gate = { 403: apiErrorSchema, 409: apiErrorSchema };

export const taskRouteContract = {
  'GET /api/tasks': {
    summary: 'The tasks, without their documents. One of the filters applies, in this order.',
    query: z.object({ project_id: z.string().optional(), unit_id: z.string().optional(), status: z.string().optional() }),
    response: z.array(listItemSchema),
  },
  'POST /api/tasks': {
    summary: 'Create a task.',
    body: z.object({ project_id: z.number(), title: z.string(), ...taskBodyFields }),
    response: z.object({ ok: z.literal(true), id: z.number() }),
    errors: { 400: apiErrorSchema, ...notFound, 500: apiErrorSchema },
  },
  'GET /api/tasks/:id': { summary: 'One task. A task key reads its own only.', params: id, response: taskDetailSchema, errors: notFound },
  'PUT /api/tasks/:id': {
    summary: 'Change a task; a field left out keeps its value.',
    params: id,
    body: z.object({
      title: z.string().optional(), status: taskStatusSchema.optional(), worktree_path: z.string().nullable().optional(),
      worktree_branch: z.string().nullable().optional(), ...taskBodyFields,
    }),
    response: okSchema,
    /** 409: a waiting approval (`pending_approval`, no code), `parent_archived`, `thread_archived` or `has_active_subthreads`. */
    errors: { 400: apiErrorSchema, ...notFound, 409: apiErrorSchema.extend({ ...batchOwnerShape, code: z.union([threadArchiveErrorCodeSchema, runEngineErrorCodeSchema]).optional() }), 500: apiErrorSchema },
  },
  'DELETE /api/tasks/:id': {
    summary: 'Delete a task, its window and its worktree. 409 while a workflow run has not stopped, or its worktree holds what would be lost, or runs of its automation are at work and `running` does not say what becomes of them.',
    params: id,
    /** `keptWorktree`: a Unit's worktree that stays where it is although the task is gone. */
    response: z.object({ ok: z.literal(true), keptWorktree: keptWorktreeSchema.optional() }),
    errors: {
      ...notFound,
      409: apiErrorSchema.extend({ ...batchOwnerShape, code: z.string(), worktree: keptWorktreeSchema.optional(), window: unclosedWindowSchema.optional(), fires: z.array(automationFireSchema).optional() }),
    },
    query: z.object({
      /** After `worktree_unverifiable`: delete the task and leave whatever is at the worktree's place. */
      forgetWorktree: z.enum(['true']).optional(),
      /** After `automation_has_running`: stop the runs first, or leave them to run. */
      running: z.enum(['stop', 'keep']).optional(),
    }),
  },
  'POST /api/tasks/:id/children': {
    summary: 'Create a task under this one (in its project, untrusted). A task key creates under its own only.',
    params: id,
    body: z.object({
      title: z.string(), description: z.string().nullable().optional(), unit_id: z.number().nullable().optional(),
      base_branch: z.string().nullable().optional(), branch: z.string().nullable().optional(),
    }),
    status: 201,
    response: z.object({ ok: z.literal(true), id: z.number() }),
    errors: { 400: apiErrorSchema, ...notFound, 429: apiErrorSchema },
  },
  'GET /api/tasks/:id/logs': { summary: "The task's execution log.", params: id, response: z.array(logSchema), errors: notFound },
  'GET /api/tasks/:id/health': {
    summary: 'Whether a running task has gone quiet.',
    params: id,
    response: z.object({ stale: z.boolean(), lastActivityAt: z.string(), staleSinceMinutes: z.number() }),
    errors: notFound,
  },
  'GET /api/tasks/:id/execution-approval': {
    summary: 'What an approval of the task would run. 404 when none is wanted.',
    params: id,
    response: approvalSchema,
    errors: { ...notFound, 409: apiErrorSchema },
  },
  'POST /api/tasks/:id/approve-execution': {
    summary: 'Approve or deny the run of an untrusted task.',
    params: id,
    body: z.object({ approved: z.boolean(), fingerprint: z.string().optional(), origin: z.enum(['creation_form', 'approval_panel', 'mission_prompt']).optional() }),
    response: okSchema,
    errors: { 400: apiErrorSchema, ...notFound, ...gate, 409: apiErrorSchema.extend(batchOwnerShape), 500: apiErrorSchema },
  },
  'POST /api/tasks/:id/retry': {
    summary: 'Put a stuck or failed task back to open.',
    params: id,
    response: okSchema,
    errors: { 400: apiErrorSchema, ...notFound, 409: apiErrorSchema },
  },
  'POST /api/tasks/:id/answer': {
    summary: "Answer the agent's questions; the task resumes.",
    params: id,
    body: z.object({ answers: z.array(z.object({ index: z.number(), value: z.union([z.string(), z.number()]) })), additionalComment: z.string().optional() }),
    response: okSchema,
    /** 409 `answer_outdated` when the task, its run or its questions changed while waiting for the thread lock, or a thread archive refusal. */
    errors: { 400: apiErrorSchema, ...notFound, 403: apiErrorSchema, 409: apiErrorSchema.extend({ ...batchOwnerShape, code: z.union([startOutdatedErrorCodeSchema, threadArchiveErrorCodeSchema, runEngineErrorCodeSchema]).optional() }) },
  },
  'POST /api/tasks/:id/recover-session': {
    summary: "Start the task's window again on its conversation.",
    params: id,
    response: z.object({ tmuxWindow: z.string(), tmuxTarget: z.string().optional(), notRestored: z.array(z.string()).optional() }),
    /** 409: `parent_archived`, `thread_archived`, `session_already_running` or a held conversation. */
    errors: { 400: apiErrorSchema, ...notFound, 403: apiErrorSchema, 409: apiErrorSchema.extend({ ...batchOwnerShape, windowId: z.number().optional(), sessionId: z.string().optional(), holder: z.string().optional() }) },
  },
  'POST /api/tasks/:id/archive': {
    summary: 'Put the task away: its window and worktree go, and its conversations are stopped and archived.',
    params: id,
    body: archiveThreadBodySchema,
    response: okSchema,
    /** 409: `conversations_active`, `conversations_left` (archived, but archive again to finish), a waiting approval or a conversation that could not be stopped. 403: open conversations and a caller that is not the operator. */
    errors: { ...notFound, 403: apiErrorSchema, 409: apiErrorSchema.extend({ ...batchOwnerShape, code: z.string().optional(), conversations: z.array(activeConversationSchema).optional() }) },
    validateInput: true,
  },
  'POST /api/tasks/:id/restore': {
    summary: 'Bring an archived task back.',
    params: id,
    response: z.object({ ok: z.literal(true), tmuxTarget: z.string(), worktreePath: z.string().nullable() }),
    /** 409: `parent_archived`, `thread_archived`, `project_closing` or a gate block. */
    errors: { 400: apiErrorSchema, ...notFound, ...gate, 409: apiErrorSchema.extend({ ...batchOwnerShape, code: z.union([threadArchiveErrorCodeSchema, projectClosingErrorCodeSchema, runEngineErrorCodeSchema]).optional() }), 500: apiErrorSchema, 501: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
