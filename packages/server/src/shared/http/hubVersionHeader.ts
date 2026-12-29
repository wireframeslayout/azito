import type { FastifyInstance } from 'fastify';
import { HUB_VERSION_HEADER } from '@azito/shared';

/** Outside the contract (docs: api-contract.md): set on every `/api` answer of this app. */
export function addHubVersionHeader(app: FastifyInstance, version: string): void {
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/api/')) reply.header(HUB_VERSION_HEADER, version);
  });
}
