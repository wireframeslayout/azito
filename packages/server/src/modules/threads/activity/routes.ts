import type { FastifyInstance } from 'fastify';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { registerRoute } from '../../../shared/http/registerRoute';
import { ThreadError } from '../Thread';
import { ThreadActivity, ThreadActivityError } from './ThreadActivity';

export interface ThreadActivityRouteOptions {
  activity: ThreadActivity;
}

export default async function threadActivityRoutes(fastify: FastifyInstance, { activity }: ThreadActivityRouteOptions): Promise<void> {
  registerRoute(fastify, 'GET /api/threads/:id/activity', async (request, reply) => {
    try {
      const rawLimit = request.query.limit;
      const limit = rawLimit === undefined ? undefined : Number(rawLimit);
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)) {
        return reply.status(400).send({ error: 'invalid_request', code: 'invalid_request' });
      }
      return activity.list(Number(request.params.id), { limit, before: request.query.before });
    } catch (err) {
      if (err instanceof ThreadError && err.code === 'thread_not_found') {
        return reply.status(404).send({ error: 'thread_not_found', code: err.code });
      }
      if (err instanceof ThreadActivityError) {
        return reply.status(400).send({ error: 'invalid_cursor', code: err.code });
      }
      throw err;
    }
  }, { preHandler: requireOperator('threads.activity') });
}
