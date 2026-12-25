import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

/** `render=skill`: the prompt of the task's own phase. */
const renderedPromptSchema = z.object({
  phase: z.string(),
  prompt: z.string(),
  nextPhase: z.string().nullable(),
});

/** Without `render`: the read-only view of the phase's default Sidekick. */
const phasePromptSchema = z.object({
  id: z.number(),
  phase: z.string(),
  prompt: z.string(),
  order: z.number(),
  enabled: z.boolean(),
  updatedAt: z.string(),
});

export const phasePromptRouteContract = {
  'GET /api/phase-prompts': {
    summary: "Each phase's default Sidekick, read-only.",
    response: z.array(phasePromptSchema),
    errors: { 500: apiErrorSchema },
  },
  'PUT /api/phase-prompts/:phase': {
    summary: 'Gone: phase prompts are edited as Sidekick packages.',
    params: z.object({ phase: z.string() }),
    responseType: 'empty',
    errors: { 410: apiErrorSchema },
  },
  'GET /api/phase-prompts/:phase': {
    summary: 'The prompt of one phase. A task may only render its own (render=skill&task_id=).',
    params: z.object({ phase: z.string() }),
    query: z.object({ render: z.string().optional(), task_id: z.string().optional() }),
    response: z.union([phasePromptSchema, renderedPromptSchema]),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema },
    access: { classes: ['task'], operation: 'phase-prompts.render', conditional: true },
  },
} satisfies Record<string, RouteDefinition>;
