import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { z } from 'zod';
import { OPERATOR_PRINCIPAL, CLIENT_SCOPES } from '../../shared/auth/Principal';
import { requireUiTokenOperator } from '../../shared/auth/requireOperator';
import { CLIENT_KINDS, type Client } from './Client';
import type { ClientService } from './ClientService';

export interface ClientRouteOptions {
  clientService: ClientService;
}

const nameSchema = z.string().trim().min(1).max(64);
const registerSchema = z.strictObject({ name: nameSchema, kind: z.enum(CLIENT_KINDS), scope: z.enum(CLIENT_SCOPES) });
const renameSchema = z.strictObject({ name: nameSchema });

type ClientParams = { Params: { id: string } };

function invalidBody(reply: FastifyReply, error: z.ZodError): FastifyReply {
  return reply.status(400).send({ error: z.prettifyError(error) });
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
  fastify.get('/api/auth/me', { config: { auth: { classes: ['client'], operation: 'auth.me' } } }, async (request) => {
    const principal = request.principal ?? OPERATOR_PRINCIPAL;
    if (principal.class !== 'client') return { kind: principal.class };
    return { kind: 'client', client: clientService.find(principal.id!) };
  });

  fastify.get('/api/clients', { preHandler }, async () => clientService.list());

  fastify.post('/api/clients', { preHandler }, async (request, reply) => {
    const body = registerSchema.safeParse(request.body);
    if (!body.success) return invalidBody(reply, body.error);
    return clientService.register(body.data, request.principal ?? OPERATOR_PRINCIPAL);
  });

  fastify.patch<ClientParams>('/api/clients/:id', { preHandler }, async (request, reply) => {
    const body = renameSchema.safeParse(request.body);
    if (!body.success) return invalidBody(reply, body.error);
    const client = findOr404(request.params.id, reply);
    if (!client) return reply;
    return clientService.rename(client.id, body.data.name, request.principal ?? OPERATOR_PRINCIPAL);
  });

  fastify.post<ClientParams>('/api/clients/:id/revoke', { preHandler }, async (request, reply) => {
    const client = findOr404(request.params.id, reply);
    if (!client) return reply;
    return clientService.revoke(client.id, request.principal ?? OPERATOR_PRINCIPAL);
  });

  fastify.post<ClientParams>('/api/clients/:id/token', { preHandler }, async (request, reply) => {
    const client = findOr404(request.params.id, reply);
    if (!client) return reply;
    if (client.revokedAt) return reply.status(409).send({ error: 'client_revoked' });
    return clientService.reissueToken(client.id, request.principal ?? OPERATOR_PRINCIPAL);
  });

  done();
};

export default clientRoutes;
