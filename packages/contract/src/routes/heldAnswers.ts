import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';
import { actionAnswerSchema } from './actions';
import { answerSchema } from './agentSessions';

// Answers kept for a few seconds, during which they can be taken back, before they are given. `access`: the operator only.

export const heldAnswerSourceSchema = z.enum(['action', 'session_request', 'wiki_proposal', 'run_decision', 'execution_approval', 'run_step', 'run_item', 'automation_fire']);
export const heldAnswerStateSchema = z.enum(['held', 'sending', 'sent', 'cancelled', 'returned', 'closed']);
/** Says how to word a `title` that is only a name. */
export const titleKeySchema = z.enum(['step', 'plan', 'execution']);
/** Words a fixed choice in the language of the screen; `label` is for a screen that does not know the key. */
export const choiceLabelKeySchema = z.enum(['apply', 'reject', 'done', 'retry', 'skip', 'skip_dependents', 'skip_unlink', 'stop_batch', 'remerge', 'start', 'decline']);

const itemIdSchema = z.string().regex(/^[1-9][0-9]*$/);
/** `apply` needs the confirmations of what a person has to judge about the proposal. */
export const wikiProposalAnswerSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('apply'), acknowledgeSecrets: z.boolean().optional(), confirmUnseen: z.boolean().optional() }),
  z.strictObject({ action: z.literal('reject') }),
]);
export const runDecisionAnswerSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('approve'), comment: z.string().optional() }),
  z.strictObject({ action: z.literal('revise'), comment: z.string().min(1) }),
  z.strictObject({ action: z.literal('reject') }),
  z.strictObject({ action: z.literal('answer'), answers: z.array(z.object({ index: z.number().int().nonnegative(), value: z.union([z.string(), z.number()]) })), comment: z.string().optional() }),
]);
/** `fingerprint` is the one of the detail that was read. */
export const executionApprovalAnswerSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('approve'), fingerprint: z.string().min(1) }),
  z.strictObject({ action: z.literal('deny') }),
]);
/** The most characters a step reports, and a person writes back to it. */
export const STEP_TEXT_MAX = 4000;
const stepText = z.string()
  .refine((text) => text.trim() !== '', 'must not be blank')
  .refine((text) => [...text].length <= STEP_TEXT_MAX, `${STEP_TEXT_MAX} characters at most`);

/**
 * A confirmation is approved (an evaluation with `choice`, where the row has no answer) or sent back; a question is
 * answered. Of a push the hub has not found done, it can also be looked at again, or the run stopped.
 */
export const runStepAnswerSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('approve'), choice: z.string().min(1).optional() }),
  z.strictObject({ action: z.literal('reject'), comment: stepText }),
  z.strictObject({ action: z.literal('answer'), text: stepText }),
  z.strictObject({ action: z.literal('recheck') }),
  z.strictObject({ action: z.literal('stop') }),
]);
/**
 * A sub-thread of a batch that waits: merged again (when it stopped there), asked again, or gone on without (with what waits for it skipped too, or started
 * without it), or the whole batch stopped.
 */
export const runItemAnswerSchema = z.strictObject({ action: z.enum(['remerge', 'retry', 'skip', 'skip_dependents', 'skip_unlink', 'stop']) });
/** An issue an automation found: started as it was read, or passed over. */
export const automationFireAnswerSchema = z.strictObject({ action: z.enum(['start', 'decline']) });
const holdShape = {
  id: z.uuid(),
  itemId: itemIdSchema,
  /** The `rev` of the item as it was read. */
  rev: z.string().min(1).max(100),
  /** Required to be true where the item says `openFirst`. */
  openedDetail: z.boolean().optional(),
};

const holdSchema = z.discriminatedUnion('source', [
  z.object({ ...holdShape, source: z.literal('action'), answer: actionAnswerSchema }),
  z.object({ ...holdShape, source: z.literal('session_request'), answer: answerSchema }),
  z.object({ ...holdShape, source: z.literal('wiki_proposal'), answer: wikiProposalAnswerSchema }),
  z.object({ ...holdShape, source: z.literal('run_decision'), answer: runDecisionAnswerSchema }),
  z.object({ ...holdShape, source: z.literal('execution_approval'), answer: executionApprovalAnswerSchema }),
  z.object({ ...holdShape, source: z.literal('run_step'), answer: runStepAnswerSchema }),
  z.object({ ...holdShape, source: z.literal('run_item'), answer: runItemAnswerSchema }),
  z.object({ ...holdShape, source: z.literal('automation_fire'), answer: automationFireAnswerSchema }),
]);

export const heldAnswerSchema = z.object({
  id: z.string(),
  source: heldAnswerSourceSchema,
  itemId: z.string(),
  rev: z.string(),
  state: heldAnswerStateSchema,
  title: z.string().nullable(),
  remainingMs: z.number(),
  reasonCode: z.string().nullable(),
  reason: z.string().nullable(),
  answer: z.record(z.string(), z.unknown()).nullable(),
});

export const itemSchema = z.object({
  source: heldAnswerSourceSchema,
  itemId: z.string(),
  threadId: z.number().nullable(),
  projectId: z.number().nullable(),
  title: z.string(),
  /** The command or path a permission request is about, as written; cut with `…` when long. For the list alone. */
  subject: z.string().optional(),
  /** Why a sub-thread of a batch waits, as the hub wrote it. For the list alone. */
  reason: z.string().optional(),
  titleKey: titleKeySchema.optional(),
  open: z.boolean(),
  rev: z.string(),
  /** The number of this wait of a task, as its notice carries it. */
  waitNo: z.number().optional(),
  irreversible: z.boolean(),
  createdAt: z.string(),
  kind: z.enum(['confirm', 'todo']),
  openFirst: z.boolean(),
  /** Each `answer` can be sent as it is, the recommended one first; none: open the item to answer it. */
  choices: z.array(z.object({ id: z.string(), label: z.string(), labelKey: choiceLabelKeySchema.optional(), recommended: z.boolean(), answer: z.record(z.string(), z.unknown()) })),
  /**
   * Whether a note can go with the answer. `with_choice`: as `{ ...choice.answer, comment }`; `alone`: also without a choice, as
   * `{ action: 'comment', comment }`; null: not at all.
   */
  commentable: z.enum(['with_choice', 'alone']).nullable(),
  sessionId: z.number().nullable(),
});

/** `changed`, `not_open`, `open_detail_first` and `already_held` carry the item as it is now. */
const conflictSchema = apiErrorSchema.extend({ item: itemSchema.optional() });

const params = z.object({ id: z.string() });

export const heldAnswerRouteContract = {
  'POST /api/held-answers': {
    summary: 'Hold an answer; it is given 5 seconds later. The same `id` again answers 200 with the one already held.',
    body: holdSchema,
    response: heldAnswerSchema,
    status: [200, 201],
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 409: conflictSchema },
    validateInput: true,
  },
  'GET /api/held-answers': {
    summary: 'Held, being sent and returned answers, oldest first. A returned one carries why, and what was answered.',
    response: z.array(heldAnswerSchema),
    validateInput: true,
  },
  'POST /api/held-answers/:id/cancel': {
    summary: 'Take a held answer back (409 `already_sending` once it is being sent).',
    params,
    response: heldAnswerSchema,
    errors: { 404: apiErrorSchema, 409: apiErrorSchema },
    validateInput: true,
  },
  'POST /api/held-answers/:id/dismiss': {
    summary: 'Put a returned answer away.',
    params,
    response: heldAnswerSchema,
    errors: { 404: apiErrorSchema, 409: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
