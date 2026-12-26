import { z } from 'zod';
import { apiErrorSchema, fileField } from '../common';
import type { RouteDefinition } from '../route';

export const windowAttachmentRouteContract = {
  'POST /api/windows/:id/attachments': {
    summary: "Upload one file to the window's host (multipart). Operator only.",
    params: z.object({ id: z.string() }),
    bodyType: 'multipart',
    body: z.object({ file: fileField }),
    response: z.object({ path: z.string(), name: z.string(), size: z.number() }),
    errors: {
      400: apiErrorSchema,
      404: apiErrorSchema,
      409: z.object({ error: z.literal('unsafe_folder'), problem: z.string() }),
      413: z.object({ error: z.literal('too_large'), maxBytes: z.number() }),
      501: apiErrorSchema,
    },
  },
  'POST /api/sessions/:id/attachments': {
    summary: "Upload one file for a headless conversation, to its host (multipart). Operator only.",
    params: z.object({ id: z.string() }),
    bodyType: 'multipart',
    body: z.object({ file: fileField }),
    response: z.object({ path: z.string(), name: z.string(), size: z.number() }),
    errors: {
      400: apiErrorSchema,
      404: apiErrorSchema,
      409: z.object({ error: z.literal('unsafe_folder'), problem: z.string() }),
      413: z.object({ error: z.literal('too_large'), maxBytes: z.number() }),
      501: apiErrorSchema,
    },
  },
} satisfies Record<string, RouteDefinition>;
