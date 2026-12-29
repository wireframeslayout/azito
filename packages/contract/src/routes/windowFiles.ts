import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

export const windowFileRouteContract = {
  'GET /api/windows/:id/files': {
    summary: "Files of a window's working folder whose names match, as paths from that folder. Operator only.",
    params: z.object({ id: z.string().regex(/^[1-9][0-9]*$/) }),
    query: z.object({ q: z.string().min(1).max(200) }),
    response: z.object({ files: z.array(z.string()) }),
    errors: { 404: apiErrorSchema, 409: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
