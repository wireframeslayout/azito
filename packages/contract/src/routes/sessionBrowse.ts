import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

const numberText = z.string().regex(/^[1-9][0-9]*$/);

export const sessionBrowseRouteContract = {
  'GET /api/sessions/start-folders': {
    summary: 'The folders a conversation of a project may start in. Operator only.',
    query: z.object({ projectId: numberText, serverName: z.string().min(1).max(200) }),
    response: z.array(z.object({ cwd: z.string(), branch: z.string().nullable(), isProjectFolder: z.boolean() })),
    errors: { 404: apiErrorSchema, 409: apiErrorSchema },
    validateInput: true,
  },
  'GET /api/sessions/:id/files': {
    summary: "Files of a conversation's folder whose names match, as paths from that folder. Operator only.",
    params: z.object({ id: numberText }),
    query: z.object({ q: z.string().min(1).max(200) }),
    response: z.object({ files: z.array(z.string()) }),
    errors: { 404: apiErrorSchema, 409: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
