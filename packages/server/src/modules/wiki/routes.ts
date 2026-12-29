// HTTP of the wiki (contract: packages/contract/src/routes/wiki.ts): request to service call and back. Every route is for
// the operator, in both auth modes.
import type { FastifyInstance } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import type { WikiModule } from './createWikiModule';
import {
  applySchema, historyQuerySchema, idSchema, parseWikiInput, projectQuerySchema, proposalInputSchema, proposalsQuerySchema, scopeSchema,
  revertToSeenSchema, reviewSchema, searchQuerySchema, settingsSchema,
} from './wikiSchemas';
import type { WikiAccess, WikiScope } from './wikiTypes';

export interface WikiRouteOptions {
  wiki: WikiModule;
}

const OPERATOR: WikiAccess = { role: 'operator' };

/** `?projectId=` names a project page; without it the page is a global one. */
function scopeOfQuery(query: unknown): WikiScope {
  const { projectId } = parseWikiInput(projectQuerySchema, query);
  return parseWikiInput(scopeSchema, projectId === undefined ? { type: 'global' } : { type: 'project', projectId });
}

const idOf = (request: { params: { id: string } }): number => parseWikiInput(idSchema, request.params.id);

export default async function wikiRoutes(fastify: FastifyInstance, options: WikiRouteOptions): Promise<void> {
  const { queries, changes, pages } = options.wiki;
  const preHandler = requireOperator('wiki');
  const ok = { ok: true as const };

  registerRoute(fastify, 'GET /api/wiki/status', async () => queries.status(), { preHandler });
  registerRoute(fastify, 'GET /api/wiki/pages', async (request) =>
    queries.listPages(OPERATOR, parseWikiInput(projectQuerySchema, request.query).projectId), { preHandler });
  registerRoute(fastify, 'GET /api/wiki/pages/:pageId', async (request) =>
    queries.readPage(OPERATOR, scopeOfQuery(request.query), request.params.pageId), { preHandler });
  registerRoute(fastify, 'POST /api/wiki/pages/:pageId/review', async (request) => {
    await pages.review(OPERATOR, scopeOfQuery(request.query), request.params.pageId, parseWikiInput(reviewSchema, request.body));
    return ok;
  }, { preHandler });
  registerRoute(fastify, 'POST /api/wiki/pages/:pageId/revert-to-seen', async (request) =>
    pages.revertToSeen(OPERATOR, scopeOfQuery(request.query), request.params.pageId, parseWikiInput(revertToSeenSchema, request.body)), { preHandler });
  registerRoute(fastify, 'GET /api/wiki/search', async (request) =>
    queries.search(OPERATOR, parseWikiInput(searchQuerySchema, request.query)), { preHandler });

  registerRoute(fastify, 'POST /api/wiki/proposals', async (request, reply) => {
    const result = await changes.propose(OPERATOR, parseWikiInput(proposalInputSchema, request.body));
    return reply.status(201).send(result);
  }, { preHandler });
  registerRoute(fastify, 'GET /api/wiki/proposals', async (request) =>
    queries.listProposals(OPERATOR, parseWikiInput(proposalsQuerySchema, request.query)), { preHandler });
  registerRoute(fastify, 'GET /api/wiki/proposals/:id', async (request) => queries.getProposal(OPERATOR, idOf(request)), { preHandler });
  registerRoute(fastify, 'POST /api/wiki/proposals/:id/apply', async (request) =>
    changes.apply(OPERATOR, idOf(request), parseWikiInput(applySchema, request.body), null), { preHandler });
  registerRoute(fastify, 'POST /api/wiki/proposals/:id/reject', async (request) => {
    await changes.reject(OPERATOR, idOf(request), null, null);
    return ok;
  }, { preHandler });

  registerRoute(fastify, 'GET /api/wiki/history', async (request) =>
    queries.history(OPERATOR, parseWikiInput(historyQuerySchema, request.query)), { preHandler });
  registerRoute(fastify, 'GET /api/wiki/operations/:id/diff', async (request) => queries.revertPreview(OPERATOR, idOf(request)), { preHandler });
  registerRoute(fastify, 'POST /api/wiki/operations/:id/revert', async (request) => pages.revert(OPERATOR, idOf(request)), { preHandler });

  registerRoute(fastify, 'GET /api/wiki/settings', async () => queries.getSettings(), { preHandler });
  registerRoute(fastify, 'PUT /api/wiki/settings', async (request) => {
    queries.updateSettings(OPERATOR, parseWikiInput(settingsSchema, request.body));
    return queries.getSettings();
  }, { preHandler });
}
