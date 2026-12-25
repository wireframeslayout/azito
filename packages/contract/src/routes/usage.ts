import { z } from 'zod';
import type { RouteDefinition } from '../route';

export const usageRouteContract = {
  'GET /api/usage': {
    summary: 'Token usage by agent type. Each agent reports its own shape; agents without data are left out.',
    response: z.record(z.string(), z.unknown()),
    clientRead: true,
  },
} satisfies Record<string, RouteDefinition>;
