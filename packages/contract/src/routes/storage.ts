import { z } from 'zod';
import { apiErrorSchema, fileField, okSchema } from '../common';
import type { RouteDefinition } from '../route';

// Refusals of the storage routes are `{ error, code }`.

const id = z.object({ id: z.string() });
/** The connect-your-storage panel (a distribution may replace the default). */
const onboardingSchema = z.object({
  source: z.enum(['oss', 'distribution']),
  heading: z.string(),
  body: z.string(),
  dismissible: z.boolean(),
  options: z.array(z.object({
    id: z.string(), title: z.string(), description: z.string(), kind: z.enum(['connect-s3', 'local-minio', 'link', 'managed']),
    href: z.string().optional(), defaults: z.object({ endpoint: z.string(), bucket: z.string() }).optional(),
  })),
});
const filename = z.object({ id: z.string(), filename: z.string() });
const storedSchema = z.object({ key: z.string(), originalName: z.string(), size: z.number(), lastModified: z.string() });
const errors = { 400: apiErrorSchema, 404: apiErrorSchema, 409: apiErrorSchema, 413: apiErrorSchema, 502: apiErrorSchema };
const key = z.object({ key: z.string() });
const written = z.object({ etag: z.string() });
const save = z.object({ key: z.string(), content: z.string(), baseEtag: z.string().optional(), force: z.boolean().optional() });
const selection = { keys: z.array(z.string()), prefixes: z.array(z.string()) };
/** A save over a changed file: the latest version, or why it cannot be given. */
const saveConflict = z.object({
  error: z.string(), code: z.string().optional(), etag: z.string().optional(), content: z.string().optional(),
  latest: z.object({ error: z.string(), code: z.string() }).nullable().optional(),
});

export const storageRouteContract = {
  'GET /api/projects/:id/storage/status': {
    summary: 'Whether the storage is ready.', params: id,
    response: z.union([
      z.object({ state: z.literal('ready') }),
      z.object({ state: z.literal('unconfigured'), onboarding: onboardingSchema }),
      z.object({ state: z.literal('unreachable'), reason: z.string(), message: z.string() }),
    ]),
    errors,
  },
  'POST /api/projects/:id/storage/bucket': { summary: 'Make the bucket.', params: id, response: okSchema, errors },
  'GET /api/projects/:id/storage': { summary: "The project's files.", params: id, response: z.object({ files: z.array(storedSchema) }), errors },
  'POST /api/projects/:id/storage/upload': {
    summary: 'Upload a file. A task may upload into its own project.', params: id, bodyType: 'multipart',
    body: z.object({ prefix: z.string().optional(), file: fileField }),
    response: z.object({ ok: z.literal(true), file: storedSchema }), errors,
    access: { classes: ['task'], operation: 'storage.upload', conditional: true },
  },
  'DELETE /api/projects/:id/storage/:filename': { summary: 'Delete a file.', params: filename, response: okSchema, errors },
  'GET /api/projects/:id/storage/:filename/url': { summary: 'A presigned URL of a file.', params: filename, response: z.object({ url: z.string() }), errors },
  'GET /api/projects/:id/storage/:filename/raw': {
    summary: 'The bytes of a file (`download=true`: as an attachment).', params: filename, query: z.object({ download: z.string().optional() }),
    responseType: 'binary', errors,
  },
  'GET /api/storage/settings': {
    summary: 'The storage settings without the keys.',
    response: z.object({ endpoint: z.string(), bucket: z.string(), region: z.string(), maxFileSize: z.number(), useSsl: z.boolean() }),
  },
  'PUT /api/storage/settings': {
    summary: 'Change the storage settings.',
    body: z.object({
      endpoint: z.string().optional(), access_key: z.string().optional(), secret_key: z.string().optional(), bucket: z.string().optional(),
      region: z.string().optional(), max_file_size: z.number().optional(), use_ssl: z.boolean().optional(),
    }),
    response: okSchema,
    errors: { 400: apiErrorSchema },
  },
  'GET /api/projects/:id/storage/object': { summary: 'A file as base64.', params: id, query: key, response: z.object({ content: z.string(), etag: z.string() }), errors },
  'PUT /api/projects/:id/storage/object': { summary: 'Save a file given as base64.', params: id, body: save, response: written, errors },
  'GET /api/projects/:id/storage/content': {
    summary: 'A text file.', params: id, query: key,
    response: z.object({ content: z.string(), etag: z.string(), language: z.string(), size: z.number() }), errors,
  },
  'PUT /api/projects/:id/storage/content': { summary: 'Save a text file.', params: id, body: save, response: written, errors: { ...errors, 409: saveConflict } },
  'GET /api/projects/:id/storage/entries': {
    summary: 'One page of a folder.', params: id,
    query: z.object({ prefix: z.string().optional(), cursor: z.string().optional(), limit: z.string().optional() }),
    response: z.object({
      prefix: z.string(),
      folders: z.array(z.object({ name: z.string(), prefix: z.string() })),
      files: z.array(z.object({ key: z.string(), displayName: z.string(), size: z.number(), lastModified: z.string(), etag: z.string().nullable() })),
      nextCursor: z.string().nullable(),
    }),
    errors,
  },
  'POST /api/projects/:id/storage/folders': { summary: 'Make a folder.', params: id, body: z.object({ prefix: z.string() }), response: okSchema, errors },
  'PATCH /api/projects/:id/storage/entries': {
    summary: 'Rename a folder (`prefix`, `newName`) or a file (`key`, `displayName`); any other field is refused.', params: id,
    body: z.union([z.object({ key: z.string(), displayName: z.string() }), z.object({ prefix: z.string(), newName: z.string() })]),
    response: okSchema, errors,
  },
  'POST /api/projects/:id/storage/move': { summary: 'Move files and folders.', params: id, body: z.object({ ...selection, destPrefix: z.string() }), response: okSchema, errors },
  'POST /api/projects/:id/storage/delete': { summary: 'Delete files and folders.', params: id, body: z.object(selection), response: okSchema, errors },
  'GET /api/projects/:id/storage/stat': {
    summary: 'How much a folder holds.', params: id, query: z.object({ prefix: z.string() }),
    response: z.object({ count: z.number(), totalSize: z.number(), truncated: z.boolean() }), errors,
  },
  'GET /api/projects/:id/storage/media-url': {
    summary: 'A short-lived URL of a stored media file.', params: id, query: key,
    response: z.object({ url: z.string() }), errors: { 400: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
