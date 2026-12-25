import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuditLogService } from '../shared/audit/AuditLogService';
import type { Principal } from '../shared/auth/Principal';
import { resolvePrincipal, type ClientTokenVerifier, type TaskTokenVerifier } from '../shared/auth/resolvePrincipal';
import { evaluateRouteAuth, UNMATCHED_ROUTE } from '../shared/auth/routeAuth';
import type { ClientConnections } from '../modules/clients/ClientConnections';

export interface AuthHookDeps {
  verifyUiToken: (authHeader: string | undefined) => boolean;
  taskTokenRepo: TaskTokenVerifier;
  clients: ClientTokenVerifier;
  /** Where a client's requests in progress are kept, for revocation to cut. */
  connections: ClientConnections;
  isMediaToken: (token: string) => boolean;
  auditLogService: AuditLogService;
  /** AZITO_SCOPED_AUTH, resolved once in app/wiring.ts. */
  scopedAuthEnabled: boolean;
}

const PUBLIC_PREFIXES = ['/api/health', '/api/webhooks/', '/api/hooks/', '/api/agent-signal'];

/** Authentication and route authorization of every `/api` request (Issue #28 Phase A). */
export function registerAuthHook(app: FastifyInstance, deps: AuthHookDeps): void {
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api')) return;
    if (PUBLIC_PREFIXES.some((prefix) => request.url.startsWith(prefix))) return;
    if (request.method === 'GET' && request.routeOptions.url === '/api/media/*') {
      if (deps.isMediaToken((request.params as { '*': string })['*'])) return;
      return reply.status(401).send({ error: 'Unauthorized' });
    }

    const principal = resolvePrincipal(request.headers.authorization, deps);
    if (!principal) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
    request.principal = principal;
    if (principal.class === 'client') holdForRevocation(principal.id!, request, reply, deps.connections);
    return authorizeRoute(principal, request, reply, deps);
  });
  recheckClientBeforeHandler(app, deps);
}

/** A request can wait for its body as long as the peer likes, and an upload or download runs on: revocation cuts the connection. */
function holdForRevocation(clientId: number, request: FastifyRequest, reply: FastifyReply, connections: ClientConnections): void {
  reply.raw.once('close', connections.add(clientId, () => request.raw.socket.destroy()));
}

/**
 * `onRequest` runs before the body is read, so a client revoked while it was arriving is checked again with the token it
 * presented (a re-issue keeps the client but not the token). This covers the case where cutting the connection does not reach
 * the peer at once, e.g. behind a proxy that has already forwarded the body.
 */
function recheckClientBeforeHandler(app: FastifyInstance, deps: AuthHookDeps): void {
  app.addHook('preHandler', async (request, reply) => {
    if (request.principal?.class !== 'client') return;
    if (!resolvePrincipal(request.headers.authorization, deps)) return reply.status(401).send({ error: 'Unauthorized' });
  });
}

async function authorizeRoute(principal: Principal, request: FastifyRequest, reply: FastifyReply, deps: AuthHookDeps): Promise<FastifyReply | undefined> {
  const { allowed, operation, enforced } = evaluateRouteAuth(principal, request);
  if (allowed) return undefined;
  const refuse = enforced || deps.scopedAuthEnabled;
  auditDenial(principal, request, operation, refuse, deps.auditLogService);
  return refuse ? reply.status(403).send({ error: 'operator_required', operation }) : undefined;
}

/**
 * Best-effort: a write failure (disk full, locked DB) must never overturn the authorization decision already computed, which
 * a throw out of the hook would do by turning it into a 500 (Issue #28 third-party review finding).
 */
function auditDenial(principal: Principal, request: FastifyRequest, operation: string, refused: boolean, auditLogService: AuditLogService): void {
  try {
    auditLogService.record({
      actorClass: principal.class,
      actorId: principal.id ?? null,
      event: refused ? 'route_auth.denied' : 'route_auth.would_deny',
      // The normalized ROUTE path (e.g. '/api/tasks/:id'), never request.url: that includes the raw query string, which can carry
      // caller-supplied values (tokens pasted by mistake) into audit_log. An unmatched route has no pattern and gets the fixed
      // placeholder, so that varying the query string cannot defeat AuditLogService's flood dedup (keyed on the whole detail).
      detail: { operation, method: request.method, url: request.routeOptions.url ?? UNMATCHED_ROUTE },
    });
  } catch (err) {
    request.log.error({ err, operation }, 'route_auth audit log write failed; continuing with computed decision');
  }
}
