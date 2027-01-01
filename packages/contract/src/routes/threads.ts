import { z } from 'zod';
import { activeConversationSchema, archiveThreadBodySchema, apiErrorSchema, invalidRequestSchema, batchOwnerShape } from '../common';
import { keptWorktreeSchema } from '../keptWorktree';
import type { RouteDefinition } from '../route';
import { createSessionBodySchema, sessionRefusalSchema, sessionResourceErrorSchema, sessionSchema } from './agentSessions';
import { taskStatusSchema } from './tasks';

const positiveIdText = z.string().regex(/^[1-9][0-9]*$/).refine((value) => Number.isSafeInteger(Number(value)));
const idParam = z.object({ id: positiveIdText });
const titleSchema = z.string().trim().min(1).max(200);
export const issueReferenceSchema = z.object({ provider: z.enum(['github', 'gitlab']).optional(), ref: z.string().min(1).max(200).optional(), url: z.string().url().max(2048).optional(), title: z.string().max(200) })
  .refine((value) => !!value.url || (!!value.provider && !!value.ref));
const filterId = z.union([
  positiveIdText,
  z.literal('none'),
]);
const conversationActivitySchema = z.enum(['idle', 'running', 'waiting', 'background', 'needs_resolution', 'unreachable']);

export const threadSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  projectId: z.number().int().positive().nullable(),
  parentId: z.number().int().positive().nullable(),
  mainSessionId: z.number().int().positive().nullable(),
  archivedAt: z.string().nullable(),
  archivedWithParent: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string(),
  conversations: z.object({ open: z.number().int().nonnegative(), working: z.number().int().nonnegative(), waiting: z.number().int().nonnegative() }),
  openSubthreads: z.number().int().nonnegative(),
  /** The thread's own confirmations and to-dos that nobody has answered yet. */
  openActions: z.object({ confirm: z.number().int().nonnegative(), todo: z.number().int().nonnegative() }),
  run: z.object({ id: z.number().int().positive(), status: taskStatusSchema, engine: z.enum(['legacy', 'steps']), stoppedByPerson: z.boolean(), nothingMerged: z.boolean() }).nullable(),
  /**
   * A sub-thread as a batch of its parent has it. `held`: the batch has not let go of it. Once it has, this is there only
   * while the sub-thread's newest run is one a batch made. `confirm`: the batch asks a person about it.
   */
  batch: z.object({
    parentThreadId: z.number().int().positive(),
    /** The parent's run the batch is a step of. */
    runId: z.number().int().positive(),
    held: z.boolean(),
    state: z.enum(['waiting', 'running', 'confirm', 'done', 'skipped']),
  }).nullable(),
  /** Of a thread that has an automation. */
  automation: z.object({
    enabled: z.boolean(),
    /** Why the hub turned it off by itself; null when it did not. */
    pausedReason: z.string().nullable(),
    nextRunAt: z.string().nullable(),
    /** The zone of its schedule; null for one no time starts. */
    timeZone: z.string().nullable(),
    waitingApproval: z.number().int().nonnegative(),
    /** How the fire that ended last came out, where it did not come out well. */
    lastFailure: z.enum(['failed', 'stopped']).nullable(),
  }).nullable(),
});

const conversationListItemSchema = z.object({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  title: z.string().nullable(),
  projectId: z.number().int().positive(),
  activity: conversationActivitySchema,
  archivedAt: z.string().nullable(),
  updatedAt: z.string(),
});

export const threadDetailSchema = threadSchema.extend({
  parent: z.object({ id: z.number().int().positive(), title: z.string() }).nullable(),
  subthreads: z.array(threadSchema),
  conversationList: z.array(conversationListItemSchema),
  /** Whether the thread has an automation: a screen asks about it only then. */
  hasAutomation: z.boolean(),
  /** The subthreads of automation fires that are over, which `subthreads` leaves out. */
  doneFireSubthreads: z.number().int().nonnegative(),
});

const threadErrorSchema = apiErrorSchema.extend({ code: z.string() });
const commonThreadErrors = {
  400: z.union([invalidRequestSchema, threadErrorSchema]),
  404: threadErrorSchema,
  409: threadErrorSchema,
  500: apiErrorSchema,
};
const conversationBodySchema = createSessionBodySchema.omit({ taskId: true })
  .extend({ projectId: createSessionBodySchema.shape.projectId.optional() }).strict();
/** What making a conversation can be refused with. */
const conversationErrors = {
  400: z.union([invalidRequestSchema, sessionRefusalSchema]),
  403: apiErrorSchema,
  404: sessionRefusalSchema,
  409: z.union([sessionResourceErrorSchema, sessionRefusalSchema]),
  502: sessionRefusalSchema,
  503: apiErrorSchema,
};
const threadReferenceErrorSchema = apiErrorSchema.extend({ code: z.enum(['reference_limit', 'invalid_target']) });

export const threadRouteContract = {
  'GET /api/threads': {
    summary: 'Threads ordered by recent activity. `none` selects threads without a project or parent. The subthreads of automation '
      + 'fires that are over and hold nothing for a person are left out unless `doneFires` is `include`.',
    query: z.object({
      projectId: filterId.optional(),
      parentId: filterId.optional(),
      archived: z.enum(['true', 'false']).optional(),
      doneFires: z.literal('include').optional(),
      limit: z.string().regex(/^[1-9][0-9]*$/).refine((value) => Number(value) <= 500).optional(),
      offset: z.string().regex(/^(0|[1-9][0-9]*)$/).refine((value) => Number.isSafeInteger(Number(value))).optional(),
    }),
    response: z.object({ threads: z.array(threadSchema), total: z.number().int().nonnegative() }),
    errors: { 400: invalidRequestSchema, 500: apiErrorSchema },
    validateInput: true,
  },
  'GET /api/threads/by-issue': {
    summary: 'Threads that have a reference to an issue.',
    query: z.object({ url: z.string().url().max(2048) }),
    response: z.object({ threads: z.array(z.object({ id: z.number(), title: z.string(), archived: z.boolean() })) }),
    errors: { 400: invalidRequestSchema, 500: apiErrorSchema }, validateInput: true,
  },
  'GET /api/threads/:id': {
    summary: 'A thread, its subthreads and conversations.', params: idParam,
    response: threadDetailSchema, errors: { 404: threadErrorSchema, 500: apiErrorSchema }, validateInput: true,
  },
  'POST /api/threads': {
    summary: 'Create a thread, with its first conversation (`conversationId`) when `conversation` is given: both or neither. '
      + 'Without a title, the thread is named after that conversation.',
    body: z.object({ title: titleSchema.optional(), projectId: z.number().int().positive().nullable(), conversation: conversationBodySchema.optional(),
      issueReference: issueReferenceSchema.optional() })
      .refine((body) => body.title !== undefined || body.conversation !== undefined, { message: 'title or conversation is required' })
      .refine((body) => body.issueReference === undefined || body.conversation !== undefined, { message: 'issueReference requires a conversation' }),
    status: 201,
    // The conversation this request made (also when it is sent again); null without one.
    response: threadDetailSchema.extend({ conversationId: z.number().int().positive().nullable() }),
    errors: { ...conversationErrors, 400: z.union([invalidRequestSchema, sessionRefusalSchema, threadReferenceErrorSchema]), 409: z.union([sessionResourceErrorSchema, sessionRefusalSchema, threadReferenceErrorSchema]), 500: apiErrorSchema }, validateInput: true,
  },
  'PATCH /api/threads/:id': {
    summary: 'Rename a thread or choose its first conversation.',
    params: idParam,
    body: z.object({ title: titleSchema.optional(), mainSessionId: z.number().int().positive().nullable().optional() })
      .refine((body) => body.title !== undefined || body.mainSessionId !== undefined),
    response: threadDetailSchema,
    errors: { ...commonThreadErrors, 400: z.union([invalidRequestSchema, threadErrorSchema]) },
    validateInput: true,
  },
  'POST /api/threads/:id/archive': {
    summary: 'Archive a thread and its subthreads; their conversations are stopped and archived.', params: idParam,
    body: archiveThreadBodySchema,
    response: threadDetailSchema.extend({
      /** Worktrees of workflow runs that were not removed, so that nothing in them is lost. */
      keptWorktrees: z.array(keptWorktreeSchema.extend({ threadId: z.number().int().positive() })).optional(),
    }),
    errors: { ...commonThreadErrors, 409: threadErrorSchema.extend({ ...batchOwnerShape, conversations: z.array(activeConversationSchema).optional() }) },
    validateInput: true,
  },
  'POST /api/threads/:id/unarchive': {
    summary: 'Unarchive a thread without recreating its windows or worktrees.', params: idParam,
    response: threadDetailSchema, errors: commonThreadErrors, validateInput: true,
  },
  'POST /api/threads/:id/subthreads': {
    summary: 'Create a subthread.', params: idParam,
    body: z.object({ title: titleSchema, projectId: z.number().int().positive().optional() }),
    status: 201, response: threadDetailSchema, errors: commonThreadErrors, validateInput: true,
  },
  'POST /api/threads/:id/subthreads/from-issue': {
    summary: 'The subthread of the thread for an issue of one of its project\'s repositories: the one there is, or a new one. '
      + 'A new one is `untrusted`, with the issue\'s text as its description.',
    params: idParam,
    body: z.object({ url: z.string().url().max(2048), title: z.string().trim().min(1), body: z.string().nullable() }).strict(),
    response: z.object({ threadId: z.number().int().positive(), created: z.boolean(), archived: z.boolean() }),
    errors: commonThreadErrors,
    validateInput: true,
  },
  'POST /api/threads/:id/conversations': {
    summary: 'Add a conversation to a thread. It does not run until a message is sent.',
    params: idParam,
    body: conversationBodySchema,
    status: 201, response: sessionSchema,
    errors: conversationErrors,
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
