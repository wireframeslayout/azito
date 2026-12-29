import type { FastifyPluginCallback } from 'fastify';
import type { RouteResponse } from '@azito/contract';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import type { WaitingItems } from './WaitingItems';

export interface WaitingItemRouteOptions {
  waitingItems: WaitingItems;
}

const waitingItemRoutes: FastifyPluginCallback<WaitingItemRouteOptions> = (fastify, { waitingItems }, done) => {
  // What waits to be decided is the user's: a task key or a conversation's key is refused in compat mode too.
  const options = { preHandler: requireOperator('waiting_items.read') };

  registerRoute(fastify, 'GET /api/waiting-items', async () => waitingItems.list(), options);

  registerRoute(fastify, 'GET /api/waiting-items/:source/:itemId', async (request, reply) => {
    const { source, itemId } = request.params;
    const found = await waitingItems.one(source, itemId);
    if (!found) return reply.status(404).send({ error: 'There is no such thing to answer', code: 'not_found' });
    // What `detail` is depends on the source, which is what the contract says for each.
    return found as RouteResponse<'GET /api/waiting-items/:source/:itemId'>;
  }, options);

  done();
};

export default waitingItemRoutes;
