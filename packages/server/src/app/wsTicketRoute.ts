import type { FastifyPluginCallback } from 'fastify';
import { OPERATOR_PRINCIPAL } from '../shared/auth/Principal';
import type { WsTicketStore } from '../shared/auth/WsTicketStore';
import { registerRoute } from '../shared/http/registerRoute';
import { mayOpen } from './wsAuth';

export interface WsTicketRouteOptions {
  tickets: WsTicketStore;
}

/** Exchanges the caller's token (sent in a header) for a ticket that may go into a `/ws` URL. */
const wsTicketRoute: FastifyPluginCallback<WsTicketRouteOptions> = (fastify, opts, done) => {
  registerRoute(fastify, 'POST /api/ws-ticket', async (request, reply) => {
    const principal = request.principal ?? OPERATOR_PRINCIPAL;
    // Compat mode lets a task token through operator-only routes; it must not turn into a WebSocket that way.
    const hasSockets = principal.class === 'operator' || principal.class === 'client';
    if (!hasSockets || !mayOpen(principal, request.body.mode)) {
      return reply.status(403).send({ error: 'operator_required', operation: 'ws.ticket' });
    }
    return { ticket: opts.tickets.issue(principal, request.body.mode) };
  });

  done();
};

export default wsTicketRoute;
