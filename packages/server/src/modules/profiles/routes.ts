import type { FastifyPluginCallback } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import type { ExecutionProfileService } from './ExecutionProfileService';

export interface ProfilesRouteOptions {
  service: ExecutionProfileService;
}

const profilesRoutes: FastifyPluginCallback<ProfilesRouteOptions> = (fastify, opts, done) => {
  const preHandler = requireOperator('execution-profiles');

  registerRoute(fastify, 'GET /api/execution-profiles', async () => opts.service.list(), { preHandler });

  registerRoute(fastify, 'POST /api/execution-profiles', async (request, reply) => {
    const profile = opts.service.create(request.body);
    return reply.status(201).send(profile);
  }, { preHandler });

  registerRoute(fastify, 'PUT /api/execution-profiles/:name', async (request) =>
    opts.service.update(request.params.name, request.body), { preHandler });

  registerRoute(fastify, 'DELETE /api/execution-profiles/:name', async (request) => {
    opts.service.delete(request.params.name);
    return { ok: true as const };
  }, { preHandler });

  done();
};

export default profilesRoutes;
