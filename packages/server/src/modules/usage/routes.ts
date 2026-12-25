import type { FastifyPluginCallback } from 'fastify';
import type { UsageService } from './UsageService';
import { registerRoute } from '../../shared/http/registerRoute';

export interface UsageRouteOptions {
  usageService: UsageService;
}

const usageRoutes: FastifyPluginCallback<UsageRouteOptions> = (fastify, opts, done) => {
  const { usageService } = opts;

  registerRoute(fastify, 'GET /api/usage', async () => {
    return usageService.collect();
  });

  done();
};

export default usageRoutes;
