import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { requireUiTokenOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import type { PairingService } from './PairingService';

export interface PairingRouteOptions {
  pairingService: PairingService;
}

/** The one route here that takes no token (app/apiAuthScope.ts): the code is the credential. */
export const PAIRING_CLAIM_PATH = '/api/pairing/claim';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Who is entering a code. Behind `tailscale serve` (or the Vite proxy) every request arrives from loopback, so the address the proxy
 * appended is used there. A header from any other peer is its own claim and is ignored.
 *
 * Limit (accepted): a program on this machine that calls the hub directly can write the header, and so dodge the per-peer wait,
 * make another peer wait, or use up the code. Guessing stays bounded by the per-code limit (20 tries out of 30^8). Counting all of
 * loopback as one peer instead would let anyone behind `tailscale serve` lock out everyone else.
 */
function peerOf(request: FastifyRequest): string {
  const forwarded = request.headers['x-forwarded-for'];
  if (!LOOPBACK.has(request.ip) || typeof forwarded !== 'string') return request.ip;
  return forwarded.split(',').at(-1)!.trim() || request.ip;
}

const pairingRoutes: FastifyPluginCallback<PairingRouteOptions> = (fastify, opts, done) => {
  const { pairingService } = opts;
  const preHandler = requireUiTokenOperator('clients.manage');

  registerRoute(fastify, 'POST /api/pairing-codes', async (request) => (
    pairingService.issue(request.body.scope, request.principal ?? OPERATOR_PRINCIPAL)
  ), { preHandler });

  registerRoute(fastify, 'GET /api/pairing-codes/:id', async (request, reply) => {
    const status = pairingService.status(Number(request.params.id));
    if (!status) return reply.status(404).send({ error: 'Pairing code not found' });
    return status;
  }, { preHandler });

  // The contract's check does not replace values (validateInput): the name is trimmed here.
  registerRoute(fastify, 'POST /api/pairing/claim', async (request, reply) => {
    const { code, kind, name } = request.body;
    const result = pairingService.claim(code, { kind, name: name.trim() }, peerOf(request));
    if (result.ok) return result.issued;
    if (result.reason === 'invalid_code') return reply.status(400).send({ error: result.reason });
    return reply.status(429).header('retry-after', result.retryAfterSeconds)
      .send({ error: result.reason, retryAfterSeconds: result.retryAfterSeconds });
  }, { bodyLimit: 1024 });

  done();
};

export default pairingRoutes;
