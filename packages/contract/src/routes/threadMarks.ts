import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition } from '../route';

const id = z.number().int().positive();

export const threadMarksSchema = z.object({
  actions: z.array(z.object({
    id, sessionId: id, kind: z.enum(['confirm', 'todo']), state: z.enum(['open', 'answered', 'done', 'withdrawn']), at: z.iso.datetime(),
  })),
  subthreads: z.array(z.object({ threadId: id, sessionId: id, title: z.string(), archived: z.boolean(), at: z.iso.datetime() })),
});

export const threadMarkRouteContract = {
  'GET /api/threads/:id/marks': {
    summary: 'The confirmations, to-dos and sub-threads the conversations of a thread made, and when.',
    params: z.object({ id: z.string().regex(/^[1-9]\d{0,9}$/) }),
    response: threadMarksSchema,
    errors: { 400: invalidRequestSchema, 404: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;

export type ThreadMarks = z.infer<typeof threadMarksSchema>;
