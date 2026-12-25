import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CLIENT_SCOPES, OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { requireUiTokenOperator } from '../../shared/auth/requireOperator';
import { CLIENT_KINDS } from './Client';
import type { PairingService } from './PairingService';

export interface PairingRouteOptions {
  pairingService: PairingService;
}

/** The one route here that takes no token (app/apiAuthScope.ts): the code is the credential. */
export const PAIRING_CLAIM_PATH = '/api/pairing/claim';

const issueSchema = z.strictObject({ scope: z.enum(CLIENT_SCOPES) });
const claimSchema = z.strictObject({
  code: z.string().min(1).max(32),
  name: z.string().trim().min(1).max(64),
  kind: z.enum(CLIENT_KINDS),
});

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Who is entering a code. Behind `tailscale serve` (or the Vite proxy) every request arrives from loopback, so the address the proxy
 * appended is used there. A header from any other peer is its own claim and is ignored.
 */
function peerOf(request: FastifyRequest): string {
  const forwarded = request.headers['x-forwarded-for'];
  if (!LOOPBACK.has(request.ip) || typeof forwarded !== 'string') return request.ip;
  return forwarded.split(',').at(-1)!.trim() || request.ip;
}

const pairingRoutes: FastifyPluginCallback<PairingRouteOptions> = (fastify, opts, done) => {
  const { pairingService } = opts;
  const preHandler = requireUiTokenOperator('clients.manage');

  fastify.post('/api/pairing-codes', { preHandler }, async (request, reply) => {
    const body = issueSchema.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ error: z.prettifyError(body.error) });
    return pairingService.issue(body.data.scope, request.principal ?? OPERATOR_PRINCIPAL);
  });

  fastify.get<{ Params: { id: string } }>('/api/pairing-codes/:id', { preHandler }, async (request, reply) => {
    const status = pairingService.status(Number(request.params.id));
    if (!status) return reply.status(404).send({ error: 'Pairing code not found' });
    return status;
  });

  fastify.post(PAIRING_CLAIM_PATH, { bodyLimit: 1024 }, async (request, reply) => {
    const body = claimSchema.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ error: 'invalid_request' });
    const { code, ...device } = body.data;
    const result = pairingService.claim(code, device, peerOf(request));
    if (result.ok) return result.issued;
    if (result.reason === 'invalid_code') return reply.status(400).send({ error: result.reason });
    return reply.status(429).header('retry-after', result.retryAfterSeconds)
      .send({ error: result.reason, retryAfterSeconds: result.retryAfterSeconds });
  });

  done();
};

export default pairingRoutes;
