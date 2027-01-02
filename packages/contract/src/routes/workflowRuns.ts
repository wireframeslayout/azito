import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema, okSchema, batchOwnerShape } from '../common';
import { EFFORTS, EXECUTION_HARNESSES, PERMISSION_MODES } from '../executionSettings';
import type { RouteDefinition } from '../route';
import { runSchema } from './runs';

// Starting, stopping and following a workflow run on a thread. An operator-only route (`access.ts`): the person who starts a run
// has chosen what was shown, which is the run's approval.

const idText = z.string().regex(/^[1-9][0-9]*$/);
export const branchNameSchema = z.string().min(1).max(200);

const previewBodySchema = z.object({
  workflow: z.string().min(1).max(100),
  /** The execution profile of the steps that name none. */
  defaultProfile: z.string().min(1).max(100),
  /**
   * `new`: the run makes its own worktree. `continue`: it goes on in the worktree and branch of the run before.
   * Left out, the preview says what else it can, without a fingerprint.
   */
  workspace: z.enum(['new', 'continue']).optional(),
  serverName: z.string().min(1).max(100).optional(),
  baseBranch: branchNameSchema.optional(),
  workBranch: branchNameSchema.optional(),
  workingDirectory: z.string().min(1).max(4096).optional(),
  skipPr: z.boolean().optional(),
  /** Left out, as `workspace`. */
  request: z.string().trim().min(1).max(100_000).optional(),
  /** The sub-threads of a `many` workflow, in the order they are started in as far as `after` allows. */
  items: z.array(z.object({
    threadId: z.number().int().positive(),
    /** What its run is to do. An empty one is answered as a problem of that item. */
    request: z.string().trim().max(100_000),
    /** The sub-threads that have to be done first. */
    after: z.array(z.number().int().positive()).max(200),
    /**
     * Of a sub-thread with work from before, as the preview's `resume` says: `continue` in the worktree of a run of its
     * own, `carry` it over though it has had a run since, or `redo` what the batch before took in. To leave a sub-thread
     * out, do not list it.
     */
    previous: z.enum(['continue', 'carry', 'redo']).optional(),
  }).strict()).max(200).optional(),
  /** How many sub-threads at once. Left out, as the definition says. */
  maxParallel: z.number().int().min(1).max(3).optional(),
}).strict();

const startBodySchema = previewBodySchema.required({ workspace: true, request: true }).extend({
  /** What the preview showed. */
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  /** The same ID again answers with the run it started. */
  requestId: z.string().uuid(),
}).strict();

export const stepViewSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(['agent', 'evaluate', 'threads']),
  after: z.array(z.string()),
  when: z.record(z.string(), z.string()).optional(),
  skill: z.string().nullable(),
  question: z.string().optional(),
  choices: z.array(z.string()).optional(),
  /** Of a `threads` step: the workflow each sub-thread is run with. */
  workflow: z.string().optional(),
  /** One entry for each partner of the step. The settings are null for a profile that does not exist. */
  profiles: z.array(z.object({
    name: z.string(),
    harness: z.enum(EXECUTION_HARNESSES).nullable(),
    model: z.string().nullable(),
    effort: z.enum(EFFORTS).nullable(),
    permissionMode: z.enum(PERMISSION_MODES).nullable(),
  })),
  writes: z.boolean(),
  confirm: z.boolean(),
  conversation: z.enum(['run', 'new']),
  onFail: z.string().optional(),
  maxRetries: z.number().optional(),
});

const externalTextSchema = z.object({ title: z.string(), description: z.string() });
const layerSchema = z.enum(['builtin', 'global', 'project']);

/** A workflow a batch runs. Null when it cannot be read: the problems say why. */
const ranWorkflowSchema = z.object({
  name: z.string(), label: z.string(), layer: layerSchema, steps: z.array(stepViewSchema),
}).nullable();

export const targetViewSchema = z.object({
  serverName: z.string().nullable(),
  workingDirectory: z.string().nullable(),
  baseBranch: z.string().nullable(),
  targetBranch: z.string().nullable(),
  /** Null: the branch is named when the run makes its worktree. */
  workBranch: z.string().nullable(),
  /** The task's own preference, before a continued run's choice is applied. */
  taskSkipPr: z.boolean(),
  skipPr: z.boolean(),
  /** The worktree the run goes on in, with the number of files in it that are not committed. */
  continues: z.object({
    path: z.string(), branch: z.string(), uncommittedFiles: z.number().int().nonnegative(),
    /** A run of the thread has recorded a PR of this branch: it is used again. */
    hasPullRequest: z.boolean(),
  }).nullable(),
  repository: z.object({
    provider: z.string(), url: z.string().nullable(), owner: z.string().nullable(), repoName: z.string().nullable(),
  }).nullable(),
});

export const workflowRunPreviewSchema = z.object({
  /** Null while there are problems: it cannot be started. */
  fingerprint: z.string().nullable(),
  workflow: z.object({ name: z.string(), label: z.string(), layer: layerSchema }).nullable(),
  steps: z.array(stepViewSchema),
  target: targetViewSchema,
  /** The worktree an earlier run of the thread left, which `continue` would go on in. */
  previousWorktree: z.object({ path: z.string(), branch: z.string(), serverName: z.string().nullable(), skipPr: z.boolean().nullable() }).nullable(),
  /** Set when someone outside wrote the thread's text: all of it. */
  externalText: externalTextSchema.nullable(),
  /** There for a `many` workflow. The branches are those of `target`: the run's work branch takes the sub-threads' work. */
  batch: z.object({
    maxParallel: z.number(),
    /** The workflow has a step that pushes: the one PR of the batch is made by it. */
    pushes: z.boolean(),
    items: z.array(z.object({
      threadId: z.number(),
      title: z.string(),
      request: z.string(),
      after: z.array(z.number()),
      /** Set when someone outside wrote the sub-thread's text: all of it. */
      external: externalTextSchema.nullable(),
      /**
       * What is made of the sub-thread, with its work from before. Null while the place of the run or the list cannot be
       * worked with. `verdict`: `carry` is not run again, `merge` is only merged again, `continue` runs in its worktree,
       * `new` in a new one, `choose` waits for `previous`.
       */
      resume: z.object({
        verdict: z.enum(['carry', 'merge', 'continue', 'new', 'choose']),
        /** How it differs from what the batch before took in. */
        changed: z.array(z.enum(['fingerprint', 'ran_since', 'committed_since', 'merge_missing'])),
        /** What `previous` may say of it. */
        choices: z.array(z.enum(['continue', 'carry', 'redo'])),
        /** The worktree it has. `commits` of its branch would come into the parent's; `otherBase`: it started elsewhere. */
        worktree: z.object({
          branch: z.string(), baseBranch: z.string().nullable(), commits: z.number().int().nonnegative(), otherBase: z.boolean(),
        }).nullable(),
        /** Of a carried one: commits on the parent's branch after it was taken in, merges left out. */
        laterCommits: z.number().int().nonnegative().nullable(),
      }).nullable(),
    })),
    /** The sub-threads of the batch before that worked in the worktree the run goes on in. */
    previous: z.array(z.object({
      threadId: z.number(),
      title: z.string(),
      state: z.enum(['waiting', 'running', 'merging', 'confirm', 'done', 'skipped']),
      request: z.string().nullable(),
      after: z.array(z.number()),
    })),
    /** What each sub-thread is run with. */
    workflow: ranWorkflowSchema,
    /** What is run, once, for a sub-thread whose merge conflicts. */
    fix: ranWorkflowSchema,
  }).optional(),
  problems: z.array(z.object({
    stepId: z.string().nullable(),
    code: z.string(),
    message: z.string(),
    /** The folder, branch or name the reason is about; the folder to be trusted for `trust_required`. */
    detail: z.string().optional(),
    /** The sub-thread the reason is about. */
    threadId: z.number().optional(),
  })),
  /** The workflow has a step whose push the hub checks. */
  pushes: z.boolean(),
  /** What the person is to know before the start, of a step that pushes. Refuses nothing. */
  notices: z.array(z.object({
    /** `pr_by_hub` / `pr_by_agent`: who opens the PR. The others say what would not go through. */
    code: z.enum(['push_no_remote', 'pr_not_possible', 'pr_uncertain', 'pr_by_hub', 'pr_by_agent']),
    stepId: z.string(),
    /** With `pr_uncertain`: the hub opens the PR only if the branch gets to the registered repository too. */
    registeredOnly: z.literal(true).optional(),
  })),
});

const fileListSchema = z.object({
  total: z.number(),
  names: z.array(z.string()),
  /** Where the names would be cut: the folders whose files are counted instead of named. */
  folders: z.array(z.object({ path: z.string(), count: z.number() })).optional(),
});
const movedSchema = z.object({ from: z.string().nullable(), to: z.string().nullable() }).nullable();

/** The names of files a person should know of, by what happened to them. What is not there is not known, or is none. */
export const stepFilesSchema = z.object({
  /** Untracked files that were there when the push was looked at: they are in no commit. */
  left: fileListSchema.optional(),
  /** What the commits made during the push step changed. */
  added: fileListSchema.optional(),
  /** What a step that was not to change files found changed, the `newFiles` of it first. `remembered`: false when not all
   * the new ones can be kept. */
  changed: fileListSchema.extend({ branch: movedSchema, head: movedSchema, newFiles: z.number(), remembered: z.boolean(), approved: z.boolean().optional(),
    /** Where HEAD stood when the names were taken: an approval holds against what is committed after it. */
    since: z.object({ head: z.string(), entries: z.number(), top: z.string() }).nullable().optional(),
  }).optional(),
  /** Untracked files a person had approved, which changed again; nothing waits for this. */
  changedAgain: fileListSchema.optional(),
});
export type StepFiles = z.infer<typeof stepFilesSchema>;
export type FileList = z.infer<typeof fileListSchema>;

/** One sub-thread of a `threads` step. */
const batchItemProgressSchema = z.object({
  threadId: z.number(),
  title: z.string(),
  /** `carried`: done by a batch before, and not run again. */
  /** `deleted`: the sub-thread is not there any more, and nothing of what became of it is kept. */
  state: z.enum(['waiting', 'running', 'merging', 'confirm', 'done', 'skipped', 'carried', 'deleted']),
  archived: z.boolean(),
  reason: z.string().nullable(),
  after: z.array(z.number()),
  attempt: z.object({ number: z.number(), kind: z.enum(['work', 'fix']) }).nullable(),
  /** The sub-thread's run of the latest attempt. */
  run: z.object({ id: z.number(), number: z.number() }).nullable(),
  mergedCommit: z.string().nullable(),
  /** The untracked files its push left out of what is taken in: how many, and the first of them. */
  left: fileListSchema.nullable(),
  /** The step the sub-thread's run is at, while it is carried out; null where none can be told. */
  current: z.object({ label: z.string(), status: z.enum(['running', 'confirm']) }).nullable(),
  /** A run asked for it is not known to have stopped, though nothing of it should be going on. */
  unstopped: z.boolean(),
  /** `run_item`: the batch asks about the sub-thread. The others: a step of the sub-thread's own run asks. */
  waitingItem: z.object({ source: z.enum(['run_item', 'run_step', 'session_request']), id: z.string() }).nullable(),
});

/** A piece of why a step failed or waits: the hub's words, and what an agent wrote after them; `unknown`: kept without its writer. */
export const reasonPartSchema = z.object({ hub: z.string().nullable(), agent: z.string().nullable(), unknown: z.string().optional() });

const stepProgressSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(['agent', 'evaluate', 'threads']),
  after: z.array(z.string()),
  when: z.record(z.string(), z.string()).optional(),
  question: z.string().optional(),
  /** `confirm`: a person is awaited. `stopped`: called off with the run. `not_run`: the run ended before it was asked. */
  status: z.enum(['pending', 'running', 'confirm', 'done', 'failed', 'skipped', 'stopped', 'not_run']),
  /** 0 while nothing has been asked. */
  attempt: z.number(),
  /** The item of the list of actions that awaits the person. */
  waitingItem: z.object({ source: z.enum(['run_step', 'session_request']), id: z.string() }).nullable(),
  /** Of a `threads` step: its sub-threads, as its latest try has them. */
  items: z.array(batchItemProgressSchema).optional(),
  partners: z.array(z.object({
    rowId: z.number(),
    /** Null for a step with one partner. */
    name: z.string().nullable(),
    state: z.enum(['running', 'confirm', 'done', 'failed', 'cancelled']),
    reason: z.string().nullable(),
    /** `reason` in its parts: what is the agent's is told by them, never by what the words say. */
    reasonParts: z.array(reasonPartSchema),
    summary: z.string().nullable(),
    choice: z.string().nullable(),
    /** Of a step that pushes: where the hub's check of it stands. */
    pushCheck: z.enum(['checking', 'verified', 'pr_not_checked', 'accepted_unchecked']).nullable(),
    files: stepFilesSchema.nullable(),
    sessionId: z.number().nullable(),
    sessionNumber: z.number().nullable(),
  })),
});

export const workflowRunProgressSchema = z.object({
  runId: z.number(),
  number: z.number(),
  status: z.string(),
  /** It ended because a person stopped it. */
  stoppedByPerson: z.boolean(),
  /** It finished with every sub-thread of its batch skipped: nothing after the batch was run. */
  nothingMerged: z.boolean(),
  /** It may still move on. */
  active: z.boolean(),
  /** A stop is under way. */
  stopping: z.boolean(),
  /** A partner of the run is not known to have stopped. */
  unstopped: z.boolean(),
  /** What the run was started with cannot be read, so nothing moves it on and its steps cannot be listed. */
  held: z.boolean(),
  workflowName: z.string().nullable(),
  workflowLabel: z.string().nullable(),
  request: z.string().nullable(),
  /** The profile chosen at the start for the steps that name none; null when it is not known. */
  defaultProfile: z.string().nullable(),
  worktreePath: z.string().nullable(),
  branch: z.string().nullable(),
  /** The pull request the hub found of the run's work branch after its push step; null where none is known. */
  prUrl: z.string().nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  steps: z.array(stepProgressSchema),
});

export type WorkflowRunProgress = z.infer<typeof workflowRunProgressSchema>;
export type WorkflowRunRequest = z.infer<typeof previewBodySchema>;
export type WorkflowRunStart = z.infer<typeof startBodySchema>;
export type WorkflowRunPreview = z.infer<typeof workflowRunPreviewSchema>;

const errorSchema = apiErrorSchema.extend({ code: z.string().optional() });

const batchCandidateSchema = z.object({
  threadId: z.number(),
  title: z.string(),
  description: z.string().nullable(),
  /** The number of the issue it is made from; null where it is not. */
  issueNumber: z.number().nullable(),
  /** Why it cannot be chosen; null when nothing known without reading its files says it cannot. */
  unavailable: z.object({ code: z.string(), detail: z.string().optional() }).nullable(),
});

export type BatchCandidate = z.infer<typeof batchCandidateSchema>;

export const workflowRunRouteContract = {
  'GET /api/threads/:id/batch-candidates': {
    summary: 'The sub-threads of a thread, as choices for a `many` workflow. The preview is what says whether a run can be started.',
    params: z.object({ id: idText }),
    response: z.object({ items: z.array(batchCandidateSchema) }),
    errors: { 400: invalidRequestSchema, 404: apiErrorSchema.extend({ code: z.string().optional() }) },
    validateInput: true,
  },
  'POST /api/threads/:id/workflow-runs/preview': {
    summary: 'What a workflow run started on the thread would do, or why it cannot be started.',
    params: z.object({ id: idText }),
    body: previewBodySchema,
    response: workflowRunPreviewSchema,
    errors: { 400: z.union([invalidRequestSchema, errorSchema]), 404: errorSchema },
    validateInput: true,
  },
  'POST /api/threads/:id/workflow-runs': {
    summary: 'Start the workflow run that was previewed. 409 `workflow_changed` carries the preview as it is now.',
    params: z.object({ id: idText }),
    body: startBodySchema,
    status: 201,
    response: z.object({ run: runSchema }),
    errors: {
      400: z.union([invalidRequestSchema, errorSchema]),
      404: errorSchema,
      409: z.object({
        error: z.string(),
        code: z.string().optional(),
        preview: workflowRunPreviewSchema.optional(),
        ...batchOwnerShape,
        resources: z.record(z.string(), z.unknown()).optional(),
      }),
    },
    validateInput: true,
  },
  'POST /api/threads/:id/workflow-runs/withdraw': {
    summary: 'Give up a start that had no answer: the run it made, or null, and then 409 `start_withdrawn` when it arrives.',
    params: z.object({ id: idText }),
    body: z.object({ requestId: z.string().uuid() }).strict(),
    response: z.object({ run: runSchema.nullable() }),
    errors: { 400: invalidRequestSchema, 404: errorSchema },
    validateInput: true,
  },
  'GET /api/threads/:id/workflow-runs/:runId': {
    summary: 'Where each step of a workflow run stands.',
    params: z.object({ id: idText, runId: idText }),
    response: workflowRunProgressSchema,
    errors: { 400: invalidRequestSchema, 404: errorSchema, 409: errorSchema },
    validateInput: true,
  },
  'POST /api/threads/:id/workflow-runs/:runId/stop': {
    summary: 'Stop a workflow run and its conversations; the worktree and branch stay. A run that has ended answers ok.',
    params: z.object({ id: idText, runId: idText }),
    response: okSchema,
    errors: { 400: invalidRequestSchema, 404: errorSchema, 409: errorSchema, 503: errorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
