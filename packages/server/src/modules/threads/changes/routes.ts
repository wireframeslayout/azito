import type { FastifyInstance } from 'fastify';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { registerRoute } from '../../../shared/http/registerRoute';
import type { SqliteThreadRepository } from '../SqliteThreadRepository';
import type { ThreadChanges } from './ThreadChanges';

export interface ThreadChangeRouteOptions {
  threadRepo: Pick<SqliteThreadRepository, 'find'>;
  threadChanges: Pick<ThreadChanges, 'list'>;
}

export default async function threadChangeRoutes(fastify: FastifyInstance, { threadRepo, threadChanges }: ThreadChangeRouteOptions): Promise<void> {
  registerRoute(fastify, 'GET /api/threads/:id/changes', async (request, reply) => {
    const id = Number(request.params.id);
    if (!threadRepo.find(id)) return reply.status(404).send({ error: 'thread_not_found', code: 'thread_not_found' });
    return threadChanges.list(id, { fresh: request.query.fresh === '1' });
  }, { preHandler: requireOperator('threads.changes') });
}
