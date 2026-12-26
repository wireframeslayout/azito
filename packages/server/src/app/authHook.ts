import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuditLogService } from '../shared/audit/AuditLogService';
import type { Principal } from '../shared/auth/Principal';
import { resolvePrincipal, type ClientTokenVerifier, type SessionKeyVerifier, type TaskTokenVerifier } from '../shared/auth/resolvePrincipal';
import { evaluateRouteAuth, UNMATCHED_ROUTE } from '../shared/auth/routeAuth';
import { needsApiToken } from './apiAuthScope';
import type { ClientConnections } from '../modules/clients/ClientConnections';

export interface AuthHookDeps {
  verifyUiToken: (authHeader: string | undefined) => boolean;
  taskTokenRepo: TaskTokenVerifier;
  clients: ClientTokenVerifier;
  sessionKeys: SessionKeyVerifier;
  /** Where a client's requests in progress are kept, for revocation to cut. */
  connections: ClientConnections;
  isMediaToken: (token: string) => boolean;
  /** Whether the path below `/devtools-fe/` carries a valid signature (modules/browser/devtoolsToken.ts). */
  isDevtoolsPath: (path: string) => boolean;
  auditLogService: AuditLogService;
  /** AZITO_SCOPED_AUTH, resolved once in app/wiring.ts. */
  scopedAuthEnabled: boolean;
}

/** Authentication and route authorization of every `/api` request (Issue #28 Phase A). */
export function registerAuthHook(app: FastifyInstance, deps: AuthHookDeps): void {
  app.addHook('onRequest', async (request, reply) => {
    if (!needsApiToken(request)) return;
    const signed = signedUrlCheck(request, deps);
    if (signed !== null) return signed ? undefined : reply.status(401).send({ error: 'Unauthorized' });

    const principal = resolvePrincipal(request.headers.authorization, deps);
    if (!principal) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
    request.principal = principal;
    if (principal.class === 'client') holdForRevocation(principal.id!, request, reply, deps.connections);
    return authorizeRoute(principal, request, reply, deps);
  });
  recheckBeforeHandler(app, deps);
}

/** For the routes whose URL carries the credential: whether it is good. Null for every other request. */
function signedUrlCheck(request: FastifyRequest, deps: AuthHookDeps): boolean | null {
  const route = request.routeOptions.url;
  const rest = () => (request.params as { '*': string })['*'];
  if (route === '/api/media/*' && request.method === 'GET') return deps.isMediaToken(rest());
  if (route === '/devtools-fe/*') return deps.isDevtoolsPath(rest());
  return null;
}

/** A request can wait for its body as long as the peer likes, and an upload or download runs on: revocation cuts the connection. */
function holdForRevocation(clientId: number, request: FastifyRequest, reply: FastifyReply, connections: ClientConnections): void {
  reply.raw.once('close', connections.add(clientId, () => request.raw.socket.destroy()));
}

/**
 * `onRequest` runs before the body is read, so what can stop being good while it arrives (a revoked client, the key of a
 * conversation that ended) is checked again with the token presented (a re-issue keeps the client but not the token). For a
 * client this covers the case where cutting the connection does not reach the peer at once, e.g. behind a proxy that has
 * already forwarded the body.
 */
function recheckBeforeHandler(app: FastifyInstance, deps: AuthHookDeps): void {
  app.addHook('preHandler', async (request, reply) => {
    if (request.principal?.class !== 'client' && request.principal?.class !== 'session') return;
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
