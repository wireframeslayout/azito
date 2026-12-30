import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

// The confirmations and to-dos of a thread. There is no route that answers one. `access`: the operator only.

const kindSchema = z.enum(['confirm', 'todo']);
const stateSchema = z.enum(['open', 'answered', 'done', 'withdrawn']);

const optionIdSchema = z.string().min(1).max(40);
const evidenceTextSchema = z.string().max(10_000);
const optionShape = {
  id: optionIdSchema,
  label: z.string().max(60),
  description: z.string().max(500).optional(),
};
const quoteShape = {
  type: z.literal('quote'),
  text: evidenceTextSchema,
  source: z.string().max(200),
  url: z.url({ protocol: /^https?$/ }).max(2000).optional(),
  capturedAt: z.iso.datetime({ offset: true }).optional(),
};
const reasonShape = { type: z.literal('reason'), text: evidenceTextSchema };

/** The whole content of an action. The server's `ActionService` checks every content it writes against this. */
export const actionContentSchema = z.strictObject({
  kind: kindSchema,
  title: z.string().max(100).regex(/^[^\r\n]*$/),
  detail: z.string().max(20_000),
  options: z.array(z.strictObject(optionShape)).max(6),
  recommended: optionIdSchema.nullable(),
  evidence: z.array(z.discriminatedUnion('type', [z.strictObject(quoteShape), z.strictObject(reasonShape)])).max(20),
  irreversible: z.boolean(),
  blocks: z.string().max(500).nullable(),
});

const commentSchema = z.string().max(10_000).refine((value) => value.trim() !== '', 'blank');

const chooseShape = { action: z.literal('choose'), optionId: optionIdSchema, comment: commentSchema.optional() };
const commentShape = { action: z.literal('comment'), comment: commentSchema };
const doneShape = { action: z.literal('done'), comment: commentSchema.optional() };

export const actionAnswerSchema = z.discriminatedUnion('action', [
  z.strictObject(chooseShape), z.strictObject(commentShape), z.strictObject(doneShape),
]);

export const actionWithdrawReasonSchema = z.string().max(500).refine((value) => value.trim() !== '', 'blank');

/** As answered: no object here may refuse an extra field. */
export const actionSchema = z.object({
  id: z.number(),
  requestId: z.string(),
  threadId: z.number(),
  runId: z.number().nullable(),
  sessionId: z.number().nullable(),
  kind: kindSchema,
  title: z.string(),
  detail: z.string(),
  options: z.array(z.object(optionShape)),
  recommended: z.string().nullable(),
  evidence: z.array(z.discriminatedUnion('type', [z.object(quoteShape), z.object(reasonShape)])),
  irreversible: z.boolean(),
  blocks: z.string().nullable(),
  rev: z.number(),
  state: stateSchema,
  answer: z.discriminatedUnion('action', [
    z.object(chooseShape), z.object(commentShape), z.object(doneShape),
  ]).nullable(),
  withdrawnReason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  answeredAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  /**
   * A fixed word: why an answer still waits, or (`done`) why it never reached the conversation, or (with `deliveredAt`)
   * was cut off there before its turn began.
   */
  deliveryReason: z.string().nullable(),
});

const content = actionContentSchema.shape;
/** `evidence` may be left out or empty here so that the service refuses it as `evidence_required`. */
const createBodySchema = z.strictObject({
  requestId: z.uuid(),
  kind: content.kind,
  title: content.title,
  detail: content.detail.optional(),
  options: content.options.optional(),
  recommended: content.recommended.optional(),
  evidence: content.evidence.optional(),
  irreversible: content.irreversible,
  blocks: content.blocks.optional(),
});

/** Only the fields sent are changed; `kind` cannot be changed. */
const editBodySchema = z.strictObject({
  rev: z.number().int(),
  title: content.title.optional(),
  detail: content.detail.optional(),
  options: content.options.optional(),
  recommended: content.recommended.optional(),
  evidence: content.evidence.optional(),
  irreversible: content.irreversible.optional(),
  blocks: content.blocks.optional(),
});

const params = z.object({ id: z.string() });

/** `action_changed` carries the action as it is now, `action_not_open` its state. */
const conflictSchema = apiErrorSchema.extend({ action: actionSchema.optional(), state: stateSchema.optional() });

export const actionRouteContract = {
  'GET /api/actions': {
    summary: 'Confirmations and to-dos. `open`: oldest first, without those of archived threads; `closed`: the 100 answered or withdrawn last, with those of the sub-threads of `threadId`.',
    query: z.object({ threadId: z.string().regex(/^\d+$/).optional(), state: z.enum(['open', 'closed']) }),
    response: z.array(actionSchema),
    validateInput: true,
  },
  'GET /api/actions/:id': {
    summary: 'One confirmation or to-do.',
    params,
    response: actionSchema,
    errors: { 404: apiErrorSchema },
    validateInput: true,
  },
  'POST /api/threads/:id/actions': {
    summary: 'Make a confirmation or to-do in a thread. The same `requestId` again answers 200 with the one already made.',
    params,
    body: createBodySchema,
    response: actionSchema,
    status: [200, 201],
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema },
    validateInput: true,
  },
  'PATCH /api/actions/:id': {
    summary: 'Change the content of an open action, naming the `rev` that was read.',
    params,
    body: editBodySchema,
    response: actionSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 409: conflictSchema },
    validateInput: true,
  },
  'POST /api/actions/:id/withdraw': {
    summary: 'Withdraw an open action, saying why.',
    params,
    body: z.strictObject({ reason: actionWithdrawReasonSchema }),
    response: actionSchema,
    errors: { 404: apiErrorSchema, 409: conflictSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
