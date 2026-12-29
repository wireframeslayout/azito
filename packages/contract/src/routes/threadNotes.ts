import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition } from '../route';

const positiveIntegerText = z.string().regex(/^[1-9]\d{0,9}$/);
const params = z.object({ id: positiveIntegerText });
const versionParams = params.extend({ version: positiveIntegerText });
const writer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('operator') }),
  z.object({ kind: z.literal('session'), sessionId: z.number().int().positive() }),
]);
const note = z.object({ body: z.string(), version: z.number().int().nonnegative(), updatedBy: writer.nullable(), updatedAt: z.string().nullable() });
const version = note.extend({ updatedAt: z.string() });
const errors = { 400: z.union([invalidRequestSchema, apiErrorSchema]), 404: apiErrorSchema, 409: apiErrorSchema };
export const threadNoteBodySchema = z.string()
  .refine((body) => (body as string & { isWellFormed(): boolean }).isWellFormed() && Array.from(body).length <= 100_000, 'body must be well-formed Unicode and at most 100,000 characters')
  .meta({ maxLength: 100_000 });
export const threadNoteWriteSchema = z.object({ body: threadNoteBodySchema, baseVersion: z.number().int().nonnegative() });

export const threadNoteRouteContract = {
  'GET /api/threads/:id/note': {
    summary: 'Read the current note for a thread, including the empty version zero note.',
    params,
    response: note,
    errors,
    validateInput: true as const,
  },
  'GET /api/threads/:id/note/versions': {
    summary: 'List the recent note versions, newest first.',
    params,
    response: z.array(version.omit({ body: true })),
    errors,
    validateInput: true as const,
  },
  'GET /api/threads/:id/note/versions/:version': {
    summary: 'Read one retained thread note version.',
    params: versionParams,
    response: version,
    errors,
    validateInput: true as const,
  },
  'PUT /api/threads/:id/note': {
    summary: 'Write a thread note if its base version is current.',
    params,
    body: threadNoteWriteSchema,
    response: note,
    errors: { ...errors, 409: z.union([z.object({ error: z.string(), code: z.literal('note_changed'), note }), apiErrorSchema]) },
    validateInput: true as const,
  },
} satisfies Record<string, RouteDefinition>;
