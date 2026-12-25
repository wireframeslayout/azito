// What a `read` client may call: a fixed list, so that a new route is closed to it until someone adds it here.
//
// Left out on purpose, although they are GETs, because what they return can be turned into write access or into a secret:
// files / git / storage / media URLs (the hub's own data folder is readable through them), pane capture and transcripts (whatever
// was printed on a screen), providers / project secrets / audit log, and the task and unit execution logs — a phase prompt in them
// carries the turn token that POST /api/agent-signal accepts on its own.
const CLIENT_READ_ROUTES: ReadonlySet<string> = new Set([
  '/api/projects',
  '/api/projects/:id',
  '/api/projects/:id/servers',
  '/api/projects/:id/windows',
  '/api/tasks',
  '/api/tasks/:id',
  '/api/tasks/:id/windows',
  '/api/units',
  '/api/units/:id',
  '/api/unit-types',
  '/api/servers',
  '/api/servers/:name',
  '/api/servers/:name/status',
  '/api/servers/:name/sessions',
  '/api/servers/resources',
  '/api/servers/:name/resources',
  '/api/windows/activity-status',
  '/api/windows/pane-loading-state',
  '/api/operations',
  '/api/agent-activity',
  '/api/usage',
]);

/** `routeUrl` is the matched route's pattern (`request.routeOptions.url`), never the request's own URL. */
export function isClientReadRoute(method: string, routeUrl: string | undefined): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return routeUrl !== undefined && CLIENT_READ_ROUTES.has(routeUrl);
}

export function listClientReadRoutes(): string[] {
  return [...CLIENT_READ_ROUTES];
}
