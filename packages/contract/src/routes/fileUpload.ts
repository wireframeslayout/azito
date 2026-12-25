import { z } from 'zod';
import { apiErrorSchema, fileField, okSchema } from '../common';
import type { RouteDefinition } from '../route';

const name = z.object({ name: z.string() });
const where = { projectId: z.union([z.number(), z.string()]), destination: z.string() };
/** A refusal carries a `code` saying why. */
const errors = Object.fromEntries([400, 403, 404, 409, 413, 500, 501, 502, 503, 504, 507].map((status) => [status, apiErrorSchema])) as
  Record<400 | 403 | 404 | 409 | 413 | 500 | 501 | 502 | 503 | 504 | 507, typeof apiErrorSchema>;

export const fileUploadRouteContract = {
  'POST /api/servers/:name/files/upload/check': {
    summary: 'Which of the files to upload clash with what is there.',
    params: name,
    body: z.object({ ...where, paths: z.array(z.string()) }),
    response: z.object({
      conflicts: z.array(z.object({
        path: z.string(), kind: z.enum(['file', 'directory', 'symlink', 'other']), size: z.number().optional(), mtimeMs: z.number().optional(),
        sha256: z.string().optional(), unverifiable: z.enum(['too_large', 'permission', 'timeout', 'failed']).optional(),
      })),
      rejected: z.array(z.object({ path: z.string(), code: z.string() })),
      maxFileSize: z.number(),
    }),
    errors,
  },
  'POST /api/servers/:name/files/upload/directory': {
    summary: 'Make a folder of an upload.', params: name, body: z.object({ ...where, path: z.string() }), response: okSchema, errors,
  },
  'POST /api/servers/:name/files/upload': {
    summary: 'Upload one file (multipart: the fields first, then the file).',
    params: name,
    bodyType: 'multipart',
    body: z.object({
      ...where, path: z.string(), size: z.string(), conflict: z.enum(['fail', 'keepBoth', 'overwrite']),
      expectMtimeMs: z.string().optional(), expectSha256: z.string().optional(), file: fileField,
    }),
    response: z.object({ ok: z.literal(true), file: z.object({ name: z.string(), path: z.string(), size: z.number() }) }),
    errors,
  },
  'GET /api/files/upload-settings': { summary: 'The upload size limit.', response: z.object({ maxFileSize: z.number() }) },
  'PUT /api/files/upload-settings': { summary: 'Change the upload size limit. Operator only.', body: z.object({ maxFileSize: z.number() }), response: okSchema, errors },
} satisfies Record<string, RouteDefinition>;
