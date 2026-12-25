import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { OPERATOR_PRINCIPAL } from '../shared/auth/Principal';
import type { WsTicketStore } from '../shared/auth/WsTicketStore';
import { mayOpen } from './wsAuth';

export interface WsTicketRouteOptions {
  tickets: WsTicketStore;
}

const bodySchema = z.strictObject({ mode: z.string().max(32).nullable() });

/** Exchanges the caller's token (sent in a header) for a ticket that may go into a `/ws` URL. */
const wsTicketRoute: FastifyPluginCallback<WsTicketRouteOptions> = (fastify, opts, done) => {
  const config = { auth: { classes: ['client' as const], operation: 'ws.ticket' } };

  fastify.post('/api/ws-ticket', { config }, async (request, reply) => {
    const body = bodySchema.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ error: z.prettifyError(body.error) });
    const principal = request.principal ?? OPERATOR_PRINCIPAL;
    // Compat mode lets a task token through operator-only routes; it must not turn into a WebSocket that way.
    const hasSockets = principal.class === 'operator' || principal.class === 'client';
    if (!hasSockets || !mayOpen(principal, body.data.mode)) {
      return reply.status(403).send({ error: 'operator_required', operation: 'ws.ticket' });
    }
    return { ticket: opts.tickets.issue(principal, body.data.mode) };
  });

  done();
};

export default wsTicketRoute;
