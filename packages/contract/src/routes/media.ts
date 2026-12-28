import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

export const mediaRouteContract = {
  'GET /api/media/*': {
    summary: 'The bytes of one media file, by the signed token in the path (no Authorization header). Range requests.',
    params: z.object({ '*': z.string() }),
    responseType: 'binary',
    status: [200, 206],
    /** Of a conversation's media: 413 `too_large`; 501 `agent_outdated`, 502, 503: the server it is on cannot give it. */
    errors: { 401: apiErrorSchema, 404: apiErrorSchema, 413: apiErrorSchema, 416: null, 501: apiErrorSchema, 502: apiErrorSchema, 503: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
