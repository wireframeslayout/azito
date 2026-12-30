import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';

// What a thread refers to. Operator only. The finer rules of a target (URL shape, existence) stay in the server.

const TARGET_MAX = 2000;
const TITLE_MAX = 200;

const text = z.string().min(1).max(TARGET_MAX);
const title = z.string().max(TITLE_MAX);
const positive = z.number().int().positive();
const provider = z.enum(['github', 'gitlab']);

const fileTarget = z.object({ projectId: positive, serverName: text, path: text });
const storageTarget = z.object({ projectId: positive, key: text });
/** `projectId: null` is the global wiki. */
const wikiTarget = z.object({ projectId: positive.nullable(), pageId: text });
const threadTarget = z.object({ threadId: positive });
/** The number of a window or a chat, as shown in `W-12`. */
const windowTarget = z.object({ number: positive });
const urlTarget = z.object({ url: text });

/** Targets are strict in a body: a field of another kind refuses the request rather than being dropped. */
const added = <K extends string, T extends z.ZodType>(kind: K, target: T) =>
  z.object({ kind: z.literal(kind), target, title: title.optional(), artifact: z.boolean().optional() });

const addReferenceBodySchema = z.discriminatedUnion('kind', [
  added('issue', z.union([urlTarget.strict(), z.strictObject({ provider, ref: text })])),
  added('pull_request', urlTarget.strict()),
  added('file', fileTarget.strict()),
  added('storage', storageTarget.strict()),
  added('wiki', wikiTarget.strict()),
  added('thread', threadTarget.strict()),
  added('window', windowTarget.strict()),
  added('url', urlTarget.strict()),
]);

const referenceFields = {
  id: z.number(),
  threadId: z.number(),
  title: z.string(),
  /** It comes from the thread's issue or a run's pull request: it cannot be removed here. */
  automatic: z.boolean(),
  /** Listed among what the thread made. A pull request is listed without it. */
  artifact: z.boolean(),
  createdBy: z.object({ kind: z.enum(['operator', 'session', 'system']), id: z.number().nullable() }),
  createdAt: z.string(),
};

const reference = <K extends string, T extends z.ZodType>(kind: K, target: T) =>
  z.object({ ...referenceFields, kind: z.literal(kind), target });

export const threadReferenceSchema = z.discriminatedUnion('kind', [
  // `url: null`: the ref could not be turned into a link.
  reference('issue', z.object({ url: z.string().nullable(), provider: provider.nullable(), ref: z.string() })),
  reference('pull_request', z.object({ url: z.string().nullable(), ref: z.string() })),
  reference('file', fileTarget),
  reference('storage', storageTarget),
  reference('wiki', wikiTarget),
  reference('thread', threadTarget),
  reference('window', windowTarget),
  reference('url', urlTarget),
]);

export type AddReferenceBody = z.infer<typeof addReferenceBodySchema>;
export type UpdateReferenceBody = z.infer<typeof updateReferenceBodySchema>;
export type ThreadReference = z.infer<typeof threadReferenceSchema>;

const errors = { 400: z.union([invalidRequestSchema, apiErrorSchema]), 404: apiErrorSchema, 409: apiErrorSchema };
const threadParams = z.object({ id: z.string() });
const referenceParams = z.object({ id: z.string(), referenceId: z.string() });
const updateReferenceBodySchema = z.object({ title: title.optional(), artifact: z.boolean().optional() })
  .refine((body) => body.title !== undefined || body.artifact !== undefined, 'title or artifact is required');

export const threadReferenceRouteContract = {
  'GET /api/threads/:id/references': {
    summary: "A thread's references, in the order they were added.",
    response: z.array(threadReferenceSchema),
    errors: { 404: apiErrorSchema },
    validateInput: true,
    params: threadParams,
  },
  'POST /api/threads/:id/references': {
    summary: 'Add a reference. The same target twice stays one reference: 200 with `created: false`.',
    response: z.object({ reference: threadReferenceSchema, created: z.boolean() }),
    status: [200, 201],
    errors,
    validateInput: true,
    params: threadParams,
    body: addReferenceBodySchema,
  },
  'PATCH /api/threads/:id/references/:referenceId': {
    summary: "Change a reference's title or artifact mark.",
    response: threadReferenceSchema,
    errors,
    validateInput: true,
    params: referenceParams,
    body: updateReferenceBodySchema,
  },
  'DELETE /api/threads/:id/references/:referenceId': {
    summary: 'Remove a reference added by hand.',
    response: okSchema,
    errors,
    validateInput: true,
    params: referenceParams,
  },
} satisfies Record<string, RouteDefinition>;
