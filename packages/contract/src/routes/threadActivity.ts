import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition } from '../route';
import { threadReferenceSchema } from './threadReferences';

const positiveId = z.string().regex(/^[1-9]\d{0,9}$/);
const params = z.object({ id: positiveId });
const event = <K extends string, T extends z.ZodRawShape>(kind: K, fields: T) => z.object({
  id: z.string(), at: z.iso.datetime(), kind: z.literal(kind), ...fields,
});
const writer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('operator') }),
  z.object({ kind: z.literal('session'), sessionId: z.number().int().positive() }),
]);

export const threadActivityEventSchema = z.discriminatedUnion('kind', [
  event('conversation_started', { sessionId: z.number().int().positive(), number: z.number().int().positive(), title: z.string().nullable() }),
  event('conversation_archived', { sessionId: z.number().int().positive(), number: z.number().int().positive(), title: z.string().nullable() }),
  event('turn_ended', { sessionId: z.number().int().positive(), number: z.number().int().positive(), title: z.string().nullable(), state: z.enum(['completed', 'interrupted', 'broken', 'failed']), startedAt: z.iso.datetime().nullable() }),
  event('question_answered', { sessionId: z.number().int().positive(), number: z.number().int().positive(), title: z.string().nullable() }),
  event('run_started', { runId: z.number().int().positive(), number: z.number().int().positive() }),
  event('run_ended', { runId: z.number().int().positive(), number: z.number().int().positive(), status: z.string(), endReason: z.string().nullable(), stoppedByPerson: z.boolean(), nothingMerged: z.boolean() }),
  event('step_ended', { runId: z.number().int().positive(), stepId: z.string(), attempt: z.number().int().positive(), lane: z.number().int().nonnegative(), state: z.string(), summary: z.string().nullable(), pushUnchecked: z.boolean() }),
  event('batch_item', { runId: z.number().int().positive(), threadId: z.number().int().positive(), title: z.string(), outcome: z.enum(['merged', 'skipped', 'conflict']) }),
  event('action_created', { actionId: z.number().int().positive(), actionKind: z.enum(['confirm', 'todo']), title: z.string(), choice: z.string().nullable() }),
  event('action_answered', { actionId: z.number().int().positive(), actionKind: z.enum(['confirm', 'todo']), title: z.string(), choice: z.string().nullable() }),
  event('action_done', { actionId: z.number().int().positive(), actionKind: z.enum(['confirm', 'todo']), title: z.string(), choice: z.string().nullable() }),
  event('action_withdrawn', { actionId: z.number().int().positive(), actionKind: z.enum(['confirm', 'todo']), title: z.string(), choice: z.string().nullable() }),
  event('reference_added', { reference: threadReferenceSchema }),
  event('note_updated', { version: z.number().int().positive(), by: writer }),
  event('wiki_proposed', { proposalId: z.number().int().positive(), scope: z.discriminatedUnion('type', [z.object({ type: z.literal('global') }), z.object({ type: z.literal('project'), projectId: z.number().int().positive() })]), pageId: z.string(), title: z.string() }),
  event('wiki_applied', { proposalId: z.number().int().positive(), scope: z.discriminatedUnion('type', [z.object({ type: z.literal('global') }), z.object({ type: z.literal('project'), projectId: z.number().int().positive() })]), pageId: z.string(), title: z.string() }),
  event('subthread_created', { threadId: z.number().int().positive(), title: z.string() }),
  event('thread_archived', { title: z.string() }),
]);

const activityCursor = z.string().min(1).max(512);
export const threadActivityRouteContract = {
  'GET /api/threads/:id/activity': {
    summary: 'Read a thread activity page, newest first.',
    params,
    query: z.object({ limit: z.string().max(3).regex(/^\d+$/).optional(), before: activityCursor.optional() }),
    response: z.object({ events: z.array(threadActivityEventSchema), next: activityCursor.nullable() }),
    errors: { 400: z.union([invalidRequestSchema, apiErrorSchema]), 404: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;

export type ThreadActivityEvent = z.infer<typeof threadActivityEventSchema>;
