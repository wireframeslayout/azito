import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

const numberText = z.string().regex(/^[1-9][0-9]*$/);

const inputCandidateOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().optional(),
  insert: z.string(),
});

const inputCandidateSchema = z.object({
  trigger: z.enum(['/', '$', '@']),
  kind: z.enum(['command', 'skill', 'agent']),
  name: z.string(),
  insert: z.string(),
  description: z.string().optional(),
  argumentHint: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  source: z.enum(['builtin', 'project', 'user', 'plugin']).optional(),
  options: z.array(inputCandidateOptionSchema).optional(),
});

export const inputCandidateRouteContract = {
  'GET /api/input-candidates': {
    summary: 'Input suggestions for a conversation or a window, from the harness and the command definitions.',
    query: z.object({
      sessionId: numberText.optional(),
      windowId: numberText.optional(),
      refresh: z.enum(['true', 'false']).optional(),
    }),
    response: z.object({
      candidates: z.array(inputCandidateSchema),
      state: z.enum(['ready', 'unavailable']),
      reason: z.string().optional(),
    }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
