import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

const chatCommandSchema = z.object({
  name: z.string(),
  description: z.string(),
  agentTypes: z.array(z.string()),
  type: z.enum(['select', 'text']),
  options: z.array(z.object({ value: z.string(), label: z.string(), description: z.string().optional() })).optional(),
  output: z.string().optional(),
});

export const chatCommandRouteContract = {
  'GET /api/chat-commands': {
    summary: 'Chat command palette of one worker type.',
    query: z.object({ worker_type: z.string() }),
    response: z.object({ commands: z.array(chatCommandSchema) }),
    errors: { 400: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
