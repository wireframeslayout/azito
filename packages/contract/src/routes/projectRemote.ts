import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

const labels = z.array(z.object({ name: z.string(), color: z.string() }));

const issueSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.string(),
  labels,
  user: z.object({ login: z.string(), avatarUrl: z.string(), id: z.number().nullable() }),
  viaApp: z.boolean(),
  fromElsewhere: z.boolean(),
  isPullRequest: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  htmlUrl: z.string(),
});

const pullSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(['open', 'closed', 'merged']),
  user: z.object({ login: z.string(), avatarUrl: z.string().nullable() }),
  labels,
  htmlUrl: z.string(),
  headBranch: z.string(),
  fromFork: z.boolean().nullable(),
  baseBranch: z.string(),
  draft: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const id = z.object({ id: z.string() });
const numbered = z.object({ id: z.string(), number: z.string() });
const listQuery = z.object({ repo_id: z.string(), state: z.string().optional(), page: z.string().optional(), per_page: z.string().optional(), fresh: z.string().optional() });
const page = { page: z.number(), hasMore: z.boolean() };
const errors = { 400: apiErrorSchema, 404: apiErrorSchema, 502: apiErrorSchema };

export const projectRemoteRouteContract = {
  'GET /api/projects/:id/remote-issues': {
    summary: 'Issues of a repository on GitHub / GitLab.', params: id, query: listQuery, response: z.object({ issues: z.array(issueSchema), ...page }), errors,
  },
  'GET /api/projects/:id/remote-issues/search': {
    summary: 'Search issues.', params: id, query: z.object({ repo_id: z.string(), q: z.string() }), response: z.object({ issues: z.array(issueSchema) }), errors,
  },
  'GET /api/projects/:id/remote-issues/:number': { summary: 'One issue.', params: numbered, query: z.object({ repo_id: z.string() }), response: issueSchema, errors },
  'GET /api/projects/:id/remote-pulls': {
    summary: 'Pull requests of a repository.', params: id, query: listQuery, response: z.object({ pullRequests: z.array(pullSchema), ...page }), errors,
  },
  'GET /api/projects/:id/remote-pulls/:number': { summary: 'One pull request.', params: numbered, query: z.object({ repo_id: z.string() }), response: pullSchema, errors },
  'POST /api/projects/:id/import-issue': {
    summary: 'Make a task of an issue.',
    params: id,
    body: z.object({ repo_id: z.number(), issue_number: z.number(), unit_id: z.number(), self_review_max_attempts: z.number().optional() }),
    response: z.object({ ok: z.literal(true), taskId: z.number(), issue: z.object({ number: z.number(), title: z.string() }) }),
    errors,
  },
} satisfies Record<string, RouteDefinition>;
