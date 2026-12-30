// Whether a path written by hand (callApiAt, contractPathAt) is the path of the route it says it is. The types only hold its
// beginning and end: `${string}` also takes a `/`, so the segments are compared here, when the code runs in development and in
// tests (routePath.test.ts also checks every path written in the screens, and this list against the contract).
import type { ContractKey } from '@azito/contract';

/** The query names a route cannot be asked without. */
export const REQUIRED_QUERY: Partial<Record<ContractKey, readonly string[] | readonly (readonly string[])[]>> = {
  'GET /api/actions': ['state'],
  'GET /api/agent-watches': ['endpoint'],
  'GET /api/browser/devtools': ['server'],
  'GET /api/browser/status': ['server'],
  'POST /api/browser/stop': ['server'],
  'GET /api/messages': ['number'],
  'GET /api/messages/overview': ['number', 'since'],
  'GET /api/messages/peers': ['as'],
  'GET /api/messages/inbox': ['as'],
  'GET /api/messages/whoami': ['server', 'pane'],
  'POST /api/hooks/tmux': ['event', 'server'],
  'GET /api/projects/:id/remote-issues': ['repo_id'],
  'GET /api/threads/by-issue': [['url'], ['provider', 'ref']],
  'GET /api/projects/:id/remote-issues/:number': ['repo_id'],
  'GET /api/projects/:id/remote-issues/search': ['repo_id', 'q'],
  'GET /api/projects/:id/remote-pulls': ['repo_id'],
  'GET /api/projects/:id/remote-pulls/:number': ['repo_id'],
  'GET /api/projects/:id/storage/content': ['key'],
  'GET /api/projects/:id/storage/media-url': ['key'],
  'GET /api/projects/:id/storage/object': ['key'],
  'GET /api/projects/:id/storage/stat': ['prefix'],
  'GET /api/servers/:name/discover-repositories': ['path'],
  'GET /api/servers/:name/editor-uri': ['path', 'editor'],
  'GET /api/servers/:name/files': ['path'],
  'GET /api/servers/:name/files/binary': ['path', 'projectId'],
  'GET /api/servers/:name/files/content': ['path'],
  'GET /api/servers/:name/files/download': ['path'],
  'GET /api/servers/:name/files/media-url': ['path', 'projectId'],
  'GET /api/servers/:name/files/search': ['q', 'project_id'],
  'GET /api/servers/:name/git/commits': ['path'],
  'GET /api/servers/:name/git/diff': ['path'],
  'GET /api/servers/:name/git/worktrees': ['project_id'],
  'GET /api/transcripts/resolve-window': ['windowId'],
  'GET /api/transcripts/windows/:windowId/subagents/:agentId/entries': ['sessionId'],
  'GET /api/wiki/search': ['q'],
  'GET /api/sessions/start-folders': ['projectId', 'serverName'],
  'GET /api/sessions/:id/files': ['q'],
  'GET /api/sessions/:id/media-url': ['mediaId'],
  'GET /api/windows/:id/media-url': ['mediaId'],
  'GET /api/windows/:id/session': ['projectId'],
  'GET /api/windows/:id/files': ['q'],
};

/** `*` takes the rest of the path; `:name` one segment. */
function segmentsMatch(route: string[], path: string[]): boolean {
  const rest = route.at(-1) === '*';
  if (rest ? path.length < route.length : path.length !== route.length) return false;
  return route.every((segment, i) => (segment === '*' || segment.startsWith(':') ? path[i] !== '' : segment === path[i]));
}

/**
 * Why `path` (without `/api`) is not a path of `key`, or null. `checkQuery` is off for a caller that cannot see the query.
 */
export function pathProblem(key: ContractKey, path: string, checkQuery = true): string | null {
  const route = key.slice(key.indexOf(' ') + 1).slice('/api'.length);
  const mark = path.indexOf('?');
  const pathname = mark === -1 ? path : path.slice(0, mark);
  if (!segmentsMatch(route.split('/'), pathname.split('/'))) return `${pathname} is not a path of ${key}`;
  if (!checkQuery) return null;
  const query = new URLSearchParams(mark === -1 ? '' : path.slice(mark + 1));
  const requirement = REQUIRED_QUERY[key] ?? [];
  const alternatives = requirement.length > 0 && Array.isArray(requirement[0])
    ? requirement as readonly (readonly string[])[] : [requirement as readonly string[]];
  if (alternatives.some((group) => group.every((name) => query.has(name)))) return null;
  const missing = alternatives[0] ?? [];
  return missing.length ? `${key} needs ${missing.join(', ')} in the query` : null;
}
