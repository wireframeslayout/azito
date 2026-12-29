import type { FastifyPluginCallback } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import { SessionError } from '../sessions/Session';
import type { InputCandidateService } from '../agents/InputCandidateService';
import type { InputCandidateTargetResolver } from './InputCandidateTargetResolver';

export interface InputCandidateRouteOptions {
  service: InputCandidateService;
  resolver: InputCandidateTargetResolver;
}

/** GET /api/input-candidates — the input suggestions of a conversation or a window. */
const inputCandidateRoutes: FastifyPluginCallback<InputCandidateRouteOptions> = (fastify, opts, done) => {
  const options = { preHandler: requireOperator('input-candidates.list') };

  registerRoute(fastify, 'GET /api/input-candidates', async (request, reply) => {
    const { sessionId, windowId, refresh } = request.query;
    if ((sessionId === undefined) === (windowId === undefined)) {
      return reply.status(400).send({ error: 'Specify exactly one of sessionId or windowId', code: 'invalid_target' });
    }
    try {
      const resolved = sessionId !== undefined
        ? await opts.resolver.resolveSession(Number(sessionId))
        : await opts.resolver.resolveWindow(Number(windowId));
      if (!resolved.available) return opts.service.unavailable(resolved.harness, resolved.reason);
      return await opts.service.list(resolved.harness, resolved.target, { refresh: refresh === 'true' });
    } catch (err) {
      if (!(err instanceof SessionError)) throw err;
      return reply.status(err.status).send({ error: err.message, code: err.code });
    }
  }, options);

  done();
};

export default inputCandidateRoutes;
