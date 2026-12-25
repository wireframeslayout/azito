// HTTP of the wiki: request to service call and back. Every route is for the operator, in both auth modes.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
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
function scopeOfQuery(request: FastifyRequest): WikiScope {
  const { projectId } = parseWikiInput(projectQuerySchema, request.query);
  return parseWikiInput(scopeSchema, projectId === undefined ? { type: 'global' } : { type: 'project', projectId });
}

const idOf = (request: FastifyRequest): number => parseWikiInput(idSchema, (request.params as { id: string }).id);
const pageIdOf = (request: FastifyRequest): string => (request.params as { pageId: string }).pageId;

export default async function wikiRoutes(fastify: FastifyInstance, options: WikiRouteOptions): Promise<void> {
  const { queries, changes, pages } = options.wiki;
  fastify.addHook('preHandler', requireOperator('wiki'));

  fastify.get('/api/wiki/status', async () => queries.status());
  fastify.get('/api/wiki/pages', async (request) => queries.listPages(OPERATOR, parseWikiInput(projectQuerySchema, request.query).projectId));
  fastify.get('/api/wiki/pages/:pageId', async (request) => queries.readPage(OPERATOR, scopeOfQuery(request), pageIdOf(request)));
  fastify.post('/api/wiki/pages/:pageId/review', async (request) => {
    await pages.review(OPERATOR, scopeOfQuery(request), pageIdOf(request), parseWikiInput(reviewSchema, request.body));
    return { ok: true };
  });
  fastify.post('/api/wiki/pages/:pageId/revert-to-seen', async (request) =>
    pages.revertToSeen(OPERATOR, scopeOfQuery(request), pageIdOf(request), parseWikiInput(revertToSeenSchema, request.body)));
  fastify.get('/api/wiki/search', async (request) => queries.search(OPERATOR, parseWikiInput(searchQuerySchema, request.query)));

  fastify.post('/api/wiki/proposals', async (request, reply) => {
    const result = await changes.propose(OPERATOR, parseWikiInput(proposalInputSchema, request.body));
    return reply.status(201).send(result);
  });
  fastify.get('/api/wiki/proposals', async (request) => queries.listProposals(OPERATOR, parseWikiInput(proposalsQuerySchema, request.query)));
  fastify.get('/api/wiki/proposals/:id', async (request) => queries.getProposal(OPERATOR, idOf(request)));
  fastify.post('/api/wiki/proposals/:id/apply', async (request) => changes.apply(OPERATOR, idOf(request), parseWikiInput(applySchema, request.body)));
  fastify.post('/api/wiki/proposals/:id/reject', async (request) => {
    await changes.reject(OPERATOR, idOf(request));
    return { ok: true };
  });

  fastify.get('/api/wiki/history', async (request) => queries.history(OPERATOR, parseWikiInput(historyQuerySchema, request.query)));
  fastify.post('/api/wiki/operations/:id/revert', async (request) => pages.revert(OPERATOR, idOf(request)));

  fastify.get('/api/wiki/settings', async () => queries.getSettings());
  fastify.put('/api/wiki/settings', async (request) => {
    queries.updateSettings(OPERATOR, parseWikiInput(settingsSchema, request.body));
    return queries.getSettings();
  });
}
