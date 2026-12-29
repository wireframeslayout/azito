import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition } from '../route';

const changePlaceSchema = z.object({
  threadId: z.number(),
  projectId: z.number(),
  serverName: z.string(),
  path: z.string(),
  branch: z.string().nullable(),
  /** `base`: the difference from the merge target. `uncommitted`: only what is not committed. `recorded`: what is left on record. */
  counted: z.enum(['base', 'uncommitted', 'recorded']),
  baseBranch: z.string().nullable(),
  files: z.number().nullable(),
  additions: z.number().nullable(),
  deletions: z.number().nullable(),
  /** New files git does not track yet. They are in `files` and not in the line counts. */
  untracked: z.number().nullable(),
  problem: z.enum(['gone', 'unreachable', 'not_git', 'base_missing', 'git_missing', 'timeout', 'failed']).nullable(),
});

export type ChangePlace = z.infer<typeof changePlaceSchema>;

export const threadChangeRouteContract = {
  'GET /api/threads/:id/changes': {
    summary: 'How much was changed in each place of a thread and its subthreads. `fresh=1` counts again.',
    params: z.object({ id: z.string().regex(/^[1-9][0-9]*$/) }),
    query: z.object({ fresh: z.literal('1').optional() }),
    response: z.object({ places: z.array(changePlaceSchema), omitted: z.number().int().nonnegative() }),
    errors: { 400: invalidRequestSchema, 404: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
