import { z } from 'zod';

/**
 * Refusals about where a thread stands: parent archived, thread archived while waiting, being archived or deleted, held by
 * a batch of its parent, or active subthreads or open conversations on archive.
 */
export const threadArchiveErrorCodeSchema = z.enum([
  'parent_archived', 'thread_archived', 'thread_closing', 'owned_by_batch', 'has_active_subthreads', 'has_open_conversations',
]);

/**
 * What an `owned_by_batch` refusal adds: the thread whose batch holds this one. Added only where it can be answered (on
 * every error body it would take the contract's type past what the compiler writes out).
 */
export const batchOwnerShape = { parentThreadId: z.number().optional() };

/** A start in a project that is being deleted. */
export const projectClosingErrorCodeSchema = z.literal('project_closing');

export const archiveThreadBodySchema = z.object({
  /** Stop the conversations that are at work (refused with `conversations_active` otherwise). */
  endConversations: z.boolean().optional(),
}).optional();

/** What `conversations_active` names. */
export const activeConversationSchema = z.object({
  number: z.number().int(),
  title: z.string().nullable(),
  running: z.array(z.enum(['responding', 'background', 'scheduled', 'in_terminal'])),
});

/** A run of the other execution system was handed to an entry point. */
export const runEngineErrorCodeSchema = z.literal('run_engine_unsupported');

/** A start or decision was too old for the task's state once it reached the thread lock: answer outdated, or plan decision outdated. */
export const startOutdatedErrorCodeSchema = z.enum(['answer_outdated', 'plan_outdated']);

/** The error body most routes answer with. Some add a `code`; a refused permission names its `operation`; Fastify's own errors also carry `statusCode` and `message`. */
export const apiErrorSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
  operation: z.string().optional(),
  statusCode: z.number().optional(),
  message: z.string().optional(),
});

/** A server operation refused because chat conversations there still have work: one line each. */
export const conversationsRefusalSchema = apiErrorSchema.extend({ conversations: z.array(z.string()).optional() });

/** How a route with `validateInput` refuses a request (400). `issues` name the fields, never their values. */
export const invalidRequestSchema = z.object({
  error: z.literal('Invalid request'),
  code: z.literal('invalid_request'),
  issues: z.array(z.object({ path: z.string(), code: z.string() })),
});

export const okSchema = z.object({ ok: z.literal(true) });

/** A file part of a multipart body. */
export const fileField = z.string().meta({ format: 'binary' });

export type ApiError = z.infer<typeof apiErrorSchema>;
export type InvalidRequest = z.infer<typeof invalidRequestSchema>;
