import type { FastifyPluginCallback } from 'fastify';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { registerRoute } from '../../../shared/http/registerRoute';
import type { SqliteThreadRepository } from '../SqliteThreadRepository';
import type { SqliteThreadMarkRepository } from './SqliteThreadMarkRepository';

export interface ThreadMarkRouteOptions {
  threadRepo: Pick<SqliteThreadRepository, 'find'>;
  markRepo: SqliteThreadMarkRepository;
}

const threadMarkRoutes: FastifyPluginCallback<ThreadMarkRouteOptions> = (fastify, { threadRepo, markRepo }, done) => {
  registerRoute(fastify, 'GET /api/threads/:id/marks', async (request, reply) => {
    const id = Number(request.params.id);
    if (!threadRepo.find(id)) return reply.status(404).send({ error: 'thread_not_found', code: 'thread_not_found' });
    return markRepo.list(id);
  }, { preHandler: requireOperator('threads.marks') });
  done();
};

export default threadMarkRoutes;
