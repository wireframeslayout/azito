import type { FastifyPluginCallback } from 'fastify';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { registerRoute } from '../../../shared/http/registerRoute';
import { ThreadError } from '../Thread';
import type { ThreadArtifacts } from './ThreadArtifacts';

export interface ThreadArtifactRouteOptions {
  artifacts: Pick<ThreadArtifacts, 'list'>;
}

const threadArtifactRoutes: FastifyPluginCallback<ThreadArtifactRouteOptions> = (fastify, { artifacts }, done) => {
  registerRoute(fastify, 'GET /api/threads/:id/artifacts', async (request, reply) => {
    try {
      return artifacts.list(Number(request.params.id));
    } catch (err) {
      if (!(err instanceof ThreadError) || err.code !== 'thread_not_found') throw err;
      return reply.status(404).send({ error: err.message, code: err.code });
    }
  }, { preHandler: requireOperator('threads.artifacts') });

  done();
};

export default threadArtifactRoutes;
