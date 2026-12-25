import { z } from 'zod';
import { apiErrorSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';

const name = z.object({ name: z.string() });
const pathQuery = z.object({ path: z.string() });

const contentSchema = z.union([
  z.object({ type: z.enum(['image', 'pdf']), mimeType: z.string(), base64: z.string(), path: z.string(), size: z.number() }),
  z.object({ content: z.string(), path: z.string(), size: z.number(), language: z.string(), mtime: z.number(), hash: z.string() }),
]);

const saveFields = {
  projectId: z.number(),
  path: z.string(),
  content: z.string(),
  /** Required (with `baseHash`) unless `force`. */
  baseMtime: z.number().optional(),
  baseHash: z.string().optional(),
  force: z.boolean().optional(),
};
const saved = z.object({ ok: z.literal(true), mtime: z.number(), hash: z.string() });
const errors = { 400: apiErrorSchema, 403: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema, 500: apiErrorSchema };
/** A save over a changed file: `conflict`, with the file's time when it is known. */
/** `currentMtime` is null when the file is gone. */
const saveErrors = { ...errors, 409: apiErrorSchema.extend({ currentMtime: z.number().nullable().optional() }) };

export const fileRouteContract = {
  'GET /api/servers/:name/directories': {
    summary: 'Directory names under a path (completion).', params: name, query: z.object({ path: z.string().optional() }),
    response: z.array(z.string()), errors,
  },
  'POST /api/servers/:name/directories': {
    summary: 'Make a directory (and its parents).', params: name, body: z.object({ path: z.string() }),
    response: z.object({ ok: z.literal(true), created: z.boolean() }), errors,
  },
  'GET /api/servers/:name/files': {
    summary: 'The entries of a directory.', params: name, query: z.object({ path: z.string(), showHidden: z.string().optional() }),
    response: z.array(z.object({ name: z.string(), type: z.enum(['directory', 'file']), path: z.string(), size: z.number().optional() })),
    errors,
  },
  'GET /api/servers/:name/files/content': { summary: 'A file for viewing or editing.', params: name, query: pathQuery, response: contentSchema, errors },
  'GET /api/servers/:name/files/binary': {
    summary: "A file's bytes as base64, inside the project's working directory.", params: name,
    query: z.object({ path: z.string(), projectId: z.string() }),
    response: z.object({ content: z.string(), mtime: z.number(), hash: z.string() }), errors,
  },
  'GET /api/servers/:name/files/download': { summary: 'Download a file.', params: name, query: pathQuery, responseType: 'binary', errors },
  'PUT /api/servers/:name/files/content': { summary: 'Save a text file.', params: name, body: z.object(saveFields), response: saved, errors: saveErrors },
  'PUT /api/servers/:name/files/binary': { summary: 'Save a file given as base64.', params: name, body: z.object(saveFields), response: saved, errors: saveErrors },
  'POST /api/servers/:name/files': {
    summary: 'Create a file or a directory.', params: name,
    body: z.object({ projectId: z.number(), path: z.string(), type: z.enum(['file', 'directory']) }), response: okSchema, errors,
  },
  'DELETE /api/servers/:name/files': { summary: 'Delete a file or a directory.', params: name, body: z.object({ projectId: z.number(), path: z.string() }), response: okSchema, errors },
  'PATCH /api/servers/:name/files': {
    summary: 'Rename a file or a directory.', params: name,
    body: z.object({ projectId: z.number(), path: z.string(), newName: z.string() }), response: okSchema, errors,
  },
  'GET /api/servers/:name/files/search': {
    summary: 'Search file names and contents.', params: name,
    query: z.object({
      q: z.string(), project_id: z.string(), root: z.string().optional(), case: z.string().optional(), whole_word: z.string().optional(),
      regex: z.string().optional(), include: z.string().optional(), exclude: z.string().optional(),
    }),
    response: z.object({
      nameMatches: z.array(z.string()),
      contentHits: z.array(z.object({ path: z.string(), line: z.number(), column: z.number(), text: z.string(), matchStart: z.number(), matchEnd: z.number() })),
      engine: z.enum(['rg', 'grep', 'builtin']),
      truncated: z.boolean(),
      elapsedMs: z.number(),
    }),
    errors,
  },
  'GET /api/servers/:name/files/media-url': {
    summary: 'A short-lived URL of a media file on a server.', params: name, query: z.object({ path: z.string(), projectId: z.string() }),
    response: z.object({ url: z.string() }), errors: { 400: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
