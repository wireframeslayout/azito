// What a `read` client may call: the routes whose access line says `read` (packages/contract/src/access.ts, which also says
// why some GETs are left out). A new route is closed to it until its line says so.
import { routeAccess, type RouteAccess } from '@azito/contract';

const CLIENT_READ_ROUTES: ReadonlySet<string> = new Set(
  Object.entries(routeAccess as Record<string, RouteAccess>)
    .filter(([, access]) => access.who === 'operator' && access.read === true)
    .map(([key]) => key.slice(key.indexOf(' ') + 1)),
);

/** `routeUrl` is the matched route's pattern (`request.routeOptions.url`), never the request's own URL. */
export function isClientReadRoute(method: string, routeUrl: string | undefined): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return routeUrl !== undefined && CLIENT_READ_ROUTES.has(routeUrl);
}

export function listClientReadRoutes(): string[] {
  return [...CLIENT_READ_ROUTES];
}
