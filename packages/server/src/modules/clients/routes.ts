import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { listClientReadRoutes } from '../../shared/auth/clientReadRoutes';
import { requireUiTokenOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import type { Client } from './Client';
import type { ClientService } from './ClientService';

export interface ClientRouteOptions {
  clientService: ClientService;
}

const clientRoutes: FastifyPluginCallback<ClientRouteOptions> = (fastify, opts, done) => {
  const { clientService } = opts;
  const preHandler = requireUiTokenOperator('clients.manage');

  function findOr404(id: string, reply: FastifyReply): Client | null {
    const client = clientService.find(Number(id));
    if (!client) void reply.status(404).send({ error: 'Client not found' });
    return client;
  }

  // Who the presented token is: the screen uses it to tell what this device may do.
  registerRoute(fastify, 'GET /api/auth/me', async (request) => {
    const principal = request.principal ?? OPERATOR_PRINCIPAL;
    if (principal.class !== 'client') return { kind: principal.class };
    // Authentication has just read this client, so it exists.
    const client = clientService.find(principal.id!)!;
    // The screen asks for nothing outside these, so that its polling is not refused (and audited) over and over.
    const readableRoutes = principal.scope === 'read' ? ['/api/health', '/api/auth/me', ...listClientReadRoutes()] : undefined;
    return { kind: principal.class, client, readableRoutes };
  });

  registerRoute(fastify, 'GET /api/clients', async () => clientService.list(), { preHandler });

  // The contract's check does not replace values (validateInput): the name is trimmed here.
  registerRoute(fastify, 'POST /api/clients', async (request) => {
    const fields = { ...request.body, name: request.body.name.trim() };
    return clientService.register(fields, request.principal ?? OPERATOR_PRINCIPAL);
  }, { preHandler });

  registerRoute(fastify, 'PATCH /api/clients/:id', async (request, reply) => {
    const client = findOr404(request.params.id, reply);
    if (!client) return reply;
    return clientService.rename(client.id, request.body.name.trim(), request.principal ?? OPERATOR_PRINCIPAL);
  }, { preHandler });

  registerRoute(fastify, 'POST /api/clients/:id/revoke', async (request, reply) => {
    const client = findOr404(request.params.id, reply);
    if (!client) return reply;
    return clientService.revoke(client.id, request.principal ?? OPERATOR_PRINCIPAL);
  }, { preHandler });

  registerRoute(fastify, 'POST /api/clients/:id/token', async (request, reply) => {
    const client = findOr404(request.params.id, reply);
    if (!client) return reply;
    if (client.revokedAt) return reply.status(409).send({ error: 'client_revoked' });
    return clientService.reissueToken(client.id, request.principal ?? OPERATOR_PRINCIPAL);
  }, { preHandler });

  done();
};

export default clientRoutes;
