import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

export const mediaRouteContract = {
  'GET /api/media/*': {
    summary: 'The bytes of one media file, by the signed token in the path (no Authorization header). Range requests.',
    params: z.object({ '*': z.string() }),
    responseType: 'binary',
    status: [200, 206],
    errors: { 401: apiErrorSchema, 404: apiErrorSchema, 416: null },
  },
} satisfies Record<string, RouteDefinition>;
