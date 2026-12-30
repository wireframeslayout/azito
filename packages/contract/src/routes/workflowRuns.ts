import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema, okSchema } from '../common';
import { EFFORTS, EXECUTION_HARNESSES, PERMISSION_MODES } from '../executionSettings';
import type { RouteDefinition } from '../route';
import { runSchema } from './runs';

// Starting and stopping a workflow run on a thread. An operator-only route (`access.ts`): the person who starts a run
// has chosen what was shown, which is the run's approval.

const idText = z.string().regex(/^[1-9][0-9]*$/);
const branch = z.string().min(1).max(200);

const previewBodySchema = z.object({
  workflow: z.string().min(1).max(100),
  /** The execution profile of the steps that name none. */
  defaultProfile: z.string().min(1).max(100),
  /** `new`: the run makes its own worktree. `continue`: it goes on in the worktree and branch of the run before. */
  workspace: z.enum(['new', 'continue']),
  serverName: z.string().min(1).max(100).optional(),
  baseBranch: branch.optional(),
  workBranch: branch.optional(),
  workingDirectory: z.string().min(1).max(4096).optional(),
  skipPr: z.boolean().optional(),
  request: z.string().trim().min(1).max(100_000),
}).strict();

const startBodySchema = previewBodySchema.extend({
  /** What the preview showed. */
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  /** The same ID again answers with the run it started. */
  requestId: z.string().uuid(),
}).strict();

const stepViewSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(['agent', 'evaluate']),
  after: z.array(z.string()),
  when: z.record(z.string(), z.string()).optional(),
  skill: z.string().nullable(),
  question: z.string().optional(),
  choices: z.array(z.string()).optional(),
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

export const workflowRunPreviewSchema = z.object({
  /** Null while there are problems: it cannot be started. */
  fingerprint: z.string().nullable(),
  workflow: z.object({ name: z.string(), label: z.string(), layer: z.enum(['builtin', 'global', 'project']) }).nullable(),
  steps: z.array(stepViewSchema),
  target: z.object({
    serverName: z.string().nullable(),
    workingDirectory: z.string().nullable(),
    baseBranch: z.string().nullable(),
    targetBranch: z.string().nullable(),
    /** Null: the branch is named when the run makes its worktree. */
    workBranch: z.string().nullable(),
    skipPr: z.boolean(),
    /** The worktree the run goes on in, with the number of files in it that are not committed. */
    continues: z.object({ path: z.string(), branch: z.string(), uncommittedFiles: z.number().int().nonnegative() }).nullable(),
    repository: z.object({
      provider: z.string(), url: z.string().nullable(), owner: z.string().nullable(), repoName: z.string().nullable(),
    }).nullable(),
  }),
  /** Set when someone outside wrote the thread's text: all of it. */
  externalText: z.object({ title: z.string(), description: z.string() }).nullable(),
  problems: z.array(z.object({ stepId: z.string().nullable(), code: z.string(), message: z.string() })),
});

export type WorkflowRunRequest = z.infer<typeof previewBodySchema>;
export type WorkflowRunStart = z.infer<typeof startBodySchema>;
export type WorkflowRunPreview = z.infer<typeof workflowRunPreviewSchema>;

const errorSchema = apiErrorSchema.extend({ code: z.string().optional() });

export const workflowRunRouteContract = {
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
        resources: z.record(z.string(), z.unknown()).optional(),
      }),
    },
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
