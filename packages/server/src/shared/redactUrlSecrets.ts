import type { FastifyRequest } from 'fastify';

const SECRET_QUERY_KEYS = new Set(['token', 'ticket']);
/** The DevTools frontend URL carries a whole `/ws` URL, percent-encoded, in one of these. */
const NESTED_URL_KEYS = new Set(['ws', 'wss']);
const REDACTED = '[REDACTED]';

export function redactUrlSecrets(url: string): string {
  url = url.replace(/^(\/api\/media\/)[^/?#]+/, `$1${REDACTED}`);
  const qIndex = url.indexOf('?');
  if (qIndex === -1) return url;
  const hashIndex = url.indexOf('#', qIndex);
  const queryEnd = hashIndex === -1 ? url.length : hashIndex;
  const parts = url.slice(qIndex + 1, queryEnd).split('&');
  let changed = false;
  const redacted = parts.map((part) => {
    const eq = part.indexOf('=');
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    let key = rawKey;
    try {
      key = decodeURIComponent(rawKey);
    } catch {
      // malformed escape: compare the raw key
    }
    const carriesSecret = SECRET_QUERY_KEYS.has(key) || (NESTED_URL_KEYS.has(key) && /ticket|token/i.test(part.slice(eq + 1)));
    if (!carriesSecret) return part;
    changed = true;
    return `${rawKey}=${REDACTED}`;
  });
  if (!changed) return url;
  return `${url.slice(0, qIndex + 1)}${redacted.join('&')}${url.slice(queryEnd)}`;
}

export function serializeRequestForLog(request: FastifyRequest): Record<string, unknown> {
  return {
    method: request.method,
    url: redactUrlSecrets(request.url),
    version: request.headers?.['accept-version'],
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  };
}
