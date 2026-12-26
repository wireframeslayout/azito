// What a `read` device may ask the hub. The hub sends the list (`GET /api/auth/me`), so there is one of it; while it is set, the
// api() helpers refuse everything else without sending it: a screen that polls would otherwise be refused, and recorded in the audit
// log, again and again.

let readable: RegExp[] | null = null;

/** `routes`: route patterns such as `/api/tasks/:id`. Null: no limit here (the hub still decides). */
export function setReadableRoutes(routes: readonly string[] | null): void {
  readable = routes && routes.map((route) => new RegExp(`^${route.replace(/:[^/]+/g, '[^/]+')}$`));
}

/** Why this device's change was refused (a key of `common`): a `read` device is told that it is one. */
export function refusedKey(): 'errors.readOnlyRefused' | 'errors.clientRefused' {
  return readable ? 'errors.readOnlyRefused' : 'errors.clientRefused';
}

/** `path` is what api() takes: without `/api`, with or without a query. */
export function isOutOfReach(method: string, path: string): boolean {
  if (!readable) return false;
  const pathname = `/api${path.split('?')[0]}`;
  if (method === 'POST' && pathname === '/api/ws-ticket') return false;
  if (method !== 'GET' && method !== 'HEAD') return true;
  return !readable.some((pattern) => pattern.test(pathname));
}
