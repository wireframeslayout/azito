import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import { sessionKeyFormat, type SessionKeyVerifier } from '../../shared/auth/resolvePrincipal';
import { registerRoute } from '../../shared/http/registerRoute';
import type { McpProtocol } from './mcpProtocol';
import type { SessionAccess } from './wikiTools';

export interface McpRouteOptions {
  protocol: McpProtocol;
  keys: SessionKeyVerifier;
}

/** Room for a page body of the largest size, escaped as JSON. */
const BODY_LIMIT = 2 * 1024 * 1024;

/**
 * Who is calling. Only the key of a conversation: the operator passes the auth hook everywhere and names no conversation. A
 * browser page is refused whatever it presents (MCP asks for a check of `Origin`).
 */
function accessOf(request: FastifyRequest, keys: SessionKeyVerifier): SessionAccess | null {
  const principal = request.principal;
  if (principal?.class !== 'session' || request.headers.origin !== undefined) return null;
  const isCurrent = (): boolean => {
    const key = sessionKeyFormat.parseHeader(request.headers.authorization);
    return key !== null && keys.authenticate(key.subjectId, key.secret) !== null;
  };
  return { role: 'session', projectId: principal.projectId!, sessionId: principal.id!, isCurrent };
}

const REFUSED = { error: 'session_key_required' } as const;

const mcpRoutes: FastifyPluginCallback<McpRouteOptions> = (fastify, { protocol, keys }, done) => {
  registerRoute(fastify, 'POST /api/mcp', async (request, reply) => {
    const access = accessOf(request, keys);
    if (!access) return reply.status(403).send(REFUSED);
    const header = request.headers['mcp-protocol-version'];
    const answer = await protocol.handle(access, request.body, header === undefined ? undefined : String(header));
    return reply.status(answer.status).send(answer.body);
  }, { bodyLimit: BODY_LIMIT });

  // A client may ask for a stream of messages from the server: there is none.
  registerRoute(fastify, 'GET /api/mcp', async (request, reply) => {
    if (!accessOf(request, keys)) return reply.status(403).send(REFUSED);
    return reply.status(405).header('allow', 'POST').send();
  });

  done();
};

export default mcpRoutes;
