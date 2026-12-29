import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition } from '../route';
import { threadReferenceSchema } from './threadReferences';
import { scopeSchema } from './wiki';

// What a thread and its sub-threads have made, gathered from the hub's records at each call. Operator only.

const common = { threadId: z.number(), at: z.string() };

const threadArtifactSchema = z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('pull_request'), referenceId: z.number(), url: z.string().nullable(), ref: z.string(), title: z.string() }),
  z.object({ ...common, kind: z.literal('note'), version: z.number() }),
  z.object({
    ...common,
    kind: z.literal('wiki'),
    proposalId: z.number(),
    scope: scopeSchema,
    pageId: z.string(),
    title: z.string(),
    status: z.enum(['pending', 'applied']),
  }),
  z.object({ ...common, kind: z.literal('reference'), reference: threadReferenceSchema }),
]);

export type ThreadArtifact = z.infer<typeof threadArtifactSchema>;

export const threadArtifactRouteContract = {
  'GET /api/threads/:id/artifacts': {
    summary: 'What a thread and its sub-threads made, newest first: the latest 200, and how many there are.',
    params: z.object({ id: z.string().regex(/^[1-9]\d{0,9}$/) }),
    response: z.object({ artifacts: z.array(threadArtifactSchema), total: z.number() }),
    errors: { 400: z.union([invalidRequestSchema, apiErrorSchema]), 404: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
