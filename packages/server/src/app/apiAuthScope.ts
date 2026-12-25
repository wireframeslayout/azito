import { PAIRING_CLAIM_PATH } from '../modules/clients/pairingRoutes';

/** API paths that do their own check (webhook token, hook token, turn nonce) or carry nothing to protect (health). */
const PUBLIC_API_PREFIXES = ['/api/health', '/api/webhooks/', '/api/hooks/', '/api/agent-signal'];

/** Matched exactly, not by prefix: exchanging a pairing code is how a device gets its first token. */
const PUBLIC_API_PATHS: ReadonlySet<string> = new Set([PAIRING_CLAIM_PATH]);

/**
 * Whether a request must present a token: decided by the route it matched. A request that matched no route is decided by its URL.
 */
export function needsApiToken(request: { url: string; routeOptions: { url?: string } }): boolean {
  const path = request.routeOptions.url ?? request.url;
  if (path.startsWith('/devtools-fe')) return true;
  return path.startsWith('/api') && !PUBLIC_API_PATHS.has(path) && !PUBLIC_API_PREFIXES.some((prefix) => path.startsWith(prefix));
}
