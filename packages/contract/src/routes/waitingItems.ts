import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';
import { actionSchema } from './actions';
import { sessionRequestSchema } from './agentSessions';
import { heldAnswerSchema, heldAnswerSourceSchema, itemSchema } from './heldAnswers';
import { approvalSchema } from './tasks';
import { reasonPartSchema } from './workflowRuns';
import { proposalDetailSchema } from './wiki';
import { stepFilesSchema } from './workflowRuns';

// Everything that waits for the user, wherever it is kept. Answered through `POST /api/held-answers`. `access`: the operator only.

const namedItemSchema = itemSchema.extend({
  thread: z.object({ id: z.number(), title: z.string(), parent: z.object({ id: z.number(), title: z.string() }).nullable() }).nullable(),
  project: z.object({ id: z.number(), name: z.string() }).nullable(),
});

const itemOf = <S extends z.infer<typeof heldAnswerSourceSchema>>(source: S) => namedItemSchema.extend({ source: z.literal(source) });

const runStepDetailSchema = z.object({
  reasons: z.array(z.string()),
  /** Of each of `reasons`, by its place, its parts: what is the agent's is told by them, never by what the words say. */
  reasonParts: z.array(z.array(reasonPartSchema)),
  workflow: z.string().nullable(),
  stepId: z.string(),
  stepLabel: z.string(),
  attempt: z.number(),
  question: z.string().nullable(),
  choices: z.array(z.string()).nullable(),
  /** A push the hub has not found done: `recheck` and `stop` can be answered. */
  canRecheck: z.boolean(),
  partners: z.array(z.object({
    name: z.string().nullable(),
    profile: z.string().nullable(),
    state: z.string(),
    reason: z.string().nullable(),
    summary: z.string().nullable(),
    byHub: z.boolean(),
    choice: z.string().nullable(),
    files: stepFilesSchema.nullable(),
    sessionNumber: z.number().nullable(),
  })),
  previous: z.array(z.object({ name: z.string(), summary: z.string().nullable(), byHub: z.boolean() })),
});

const folderSchema = z.object({ path: z.string().nullable(), branch: z.string().nullable() });

const runItemDetailSchema = z.object({
  reason: z.string(),
  parentThreadId: z.number(),
  threadId: z.number(),
  /** 0 where no run was asked for yet. */
  attempt: z.number(),
  /** The one run that resolves a conflict has been made: merging again starts none. */
  fixUsed: z.boolean(),
  /** The sub-threads that wait for this one, directly or through others: what `skip_dependents` skips too. */
  dependents: z.array(z.object({ threadId: z.number(), title: z.string() })),
  /** There when the sub-thread stopped at its merge. */
  merge: z.object({
    parent: folderSchema,
    sub: folderSchema,
    /** The commit the batch takes the parent's branch to be at. */
    knownHead: z.string().nullable(),
    /** The commit it was found at instead: what merging again accepts. */
    seenHead: z.string().nullable(),
  }).nullable(),
  retry: z.object({
    /** A new attempt goes on in the worktree of the one before. */
    continues: z.boolean(),
    /** That worktree; null for a new one. */
    path: z.string().nullable(),
    /** The files there that are not committed; null for a new worktree, or where they cannot be read. */
    uncommittedFiles: z.number().nullable(),
    /** A folder that is not this item's where the new worktree would be: a new attempt is refused while it is there. */
    takenPath: z.string().nullable(),
    /** A branch of an earlier attempt that holds work: a new worktree is refused until it is renamed, in `repository`. */
    heldBranch: z.object({
      branch: z.string(),
      repository: z.string(),
      /** A name no branch has, and that the start does not take for an attempt's branch; null where none was found. */
      renameTo: z.string().nullable(),
    }).nullable(),
  }),
});

const automationFireDetailSchema = z.object({
  automationId: z.number(),
  automationName: z.string(),
  /** `label` is null where the workflow cannot be read now. */
  workflow: z.object({ name: z.string(), label: z.string().nullable() }),
  issue: z.object({ repository: z.string(), number: z.number(), title: z.string(), author: z.string().nullable(), url: z.string().nullable() }),
  /** What the run is given, character for character: the number, the title and the body. */
  text: z.string(),
  /** The issue read differently when it was about to be started. */
  bodyChanged: z.boolean(),
  /** Why an issue of an allowed author is asked about, or why one is asked about again. A code; null otherwise. */
  reason: z.string().nullable(),
  /** Whether what would run is still what was approved when the automation was turned on. */
  settings: z.enum(['same', 'changed', 'unknown']),
});

const detailSchema = z.union([
  z.object({ item: itemOf('action'), detail: actionSchema }),
  z.object({
    item: itemOf('session_request'),
    detail: z.object({ request: sessionRequestSchema, session: z.object({ id: z.number(), number: z.number(), title: z.string().nullable() }) }),
  }),
  z.object({ item: itemOf('wiki_proposal'), detail: proposalDetailSchema }),
  z.object({
    item: itemOf('run_decision'),
    detail: z.object({
      taskId: z.number(),
      unitId: z.number().nullable(),
      phase: z.string().nullable(),
      branch: z.string().nullable(),
      serverName: z.string().nullable(),
      plan: z.string().nullable(),
      questions: z.array(z.object({ text: z.string(), type: z.string(), options: z.array(z.string()).optional() })).nullable(),
      questionsReadable: z.boolean(),
    }),
  }),
  z.object({
    item: itemOf('execution_approval'),
    detail: z.union([
      /** What `GET /api/tasks/:id/execution-approval` answers, with the whole follow-up that would be sent. */
      approvalSchema.extend({ pendingFollowUpBody: z.string().nullable() }),
      /** Nothing to approve: it cannot be put together (it can still be denied), or it is closed. */
      z.object({ error: z.string(), code: z.string() }),
    ]),
  }),
  z.object({ item: itemOf('run_step'), detail: runStepDetailSchema }),
  z.object({ item: itemOf('run_item'), detail: runItemDetailSchema }),
  z.object({ item: itemOf('automation_fire'), detail: automationFireDetailSchema }),
]);

export const waitingItemRouteContract = {
  'GET /api/waiting-items': {
    summary: 'What waits for the user, oldest first (500 at most; `total` counts all), with the held answers. A source that failed is in `unavailable`.',
    response: z.object({
      items: z.array(namedItemSchema),
      held: z.array(heldAnswerSchema),
      unavailable: z.array(heldAnswerSourceSchema),
      total: z.number(),
    }),
    validateInput: true,
  },
  'GET /api/waiting-items/:source/:itemId': {
    summary: 'One of them with all that is needed to answer it; a closed one has `open: false`. For a proposal to the wiki the detail '
      + 'holds where something looks like a secret (`secretFindings`) and the difference of the automatic updates nobody has looked '
      + 'at (`unseenChanges`): show them before `apply` can be chosen, since the answer of that choice carries the confirmations.',
    params: z.object({ source: heldAnswerSourceSchema, itemId: z.string() }),
    response: detailSchema,
    errors: { 404: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
