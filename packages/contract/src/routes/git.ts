import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';
import { repositoryProviderSchema } from './shapes';

const name = z.object({ name: z.string() });
const errors = { 400: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema };

const diffLineSchema = z.object({ type: z.enum(['add', 'del', 'context']), content: z.string(), oldLine: z.number().nullable(), newLine: z.number().nullable() });

const fileDiffSchema = z.object({
  file: z.string(),
  status: z.enum(['A', 'M', 'D', 'R']),
  additions: z.number(),
  deletions: z.number(),
  hunks: z.array(z.object({
    oldStart: z.number(), oldLines: z.number(), newStart: z.number(), newLines: z.number(), header: z.string(), lines: z.array(diffLineSchema),
  })),
  isBinary: z.boolean(),
  group: z.enum(['staged', 'unstaged', 'untracked']).optional(),
});

export const gitRouteContract = {
  'GET /api/servers/:name/git/commits': {
    summary: 'The commits since the base branch.', params: name, query: z.object({ path: z.string(), base: z.string().optional(), worktree: z.string().optional() }),
    response: z.array(z.object({ hash: z.string(), shortHash: z.string(), author: z.string(), date: z.string(), subject: z.string() })),
    errors: { ...errors, 409: apiErrorSchema },
  },
  'GET /api/servers/:name/git/diff': {
    summary: 'The changes of a working directory.', params: name,
    query: z.object({ path: z.string(), base: z.string().optional(), commit: z.string().optional(), scope: z.string().optional(), includeUncommitted: z.string().optional(), untracked: z.string().optional(), worktree: z.string().optional() }),
    response: z.object({ baseBranch: z.string(), headBranch: z.string(), files: z.array(fileDiffSchema), truncated: z.boolean() }),
    errors: { ...errors, 409: apiErrorSchema },
  },
  'GET /api/servers/:name/git/worktrees': {
    summary: 'The worktrees of the project, with the task of each.', params: name, query: z.object({ project_id: z.string(), counts: z.string().optional() }),
    response: z.object({
      worktrees: z.array(z.object({
        path: z.string(), branch: z.string().nullable(), head: z.string(), isMain: z.boolean(), locked: z.boolean(),
        taskId: z.number().nullable(), taskTitle: z.string().nullable(), taskStatus: z.string().nullable(), orphaned: z.boolean(), changedCount: z.number().nullable(),
      })),
    }),
    errors: { ...errors, 501: apiErrorSchema },
  },
  'GET /api/repository-candidates': {
    summary: 'Repositories to offer when a project is made.', query: z.object({ q: z.string().optional(), provider: z.string().optional() }),
    response: z.object({
      candidates: z.array(z.object({
        source: z.enum(['registered', 'provider']), provider: repositoryProviderSchema, owner: z.string().nullable(), repoName: z.string().nullable(),
        httpsUrl: z.string(), defaultBranch: z.string().nullable(), private: z.boolean().nullable(), updatedAt: z.string().nullable(), hasToken: z.boolean(),
      })),
      truncated: z.boolean(),
      providerErrors: z.array(z.object({ provider: z.enum(['github', 'gitlab']), message: z.string() })),
    }),
    errors: { 400: apiErrorSchema, 500: apiErrorSchema, 501: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
