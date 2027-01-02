// Who may call each route of the hub: one line per route, whether or not it is written in the contract yet. The server
// registers by it (registerRoute), the `read` clients' list is derived from it (shared/auth/clientReadRoutes.ts), and a
// test fails when a route of the server has no line, or the server asks for something else than its line says.
// The routes of the agent process (server/src/agent/) are another server's and are not listed.
//
// The UI token and operator-scope clients pass every `who: 'operator'` route. With AZITO_SCOPED_AUTH off, a task key also
// passes those that are not `always` (recorded as route_auth.would_deny); the other principals never do.
//
// Left out of `read` on purpose, although they are GETs, because what they return can be turned into write access or into
// a secret: files / git / storage / media URLs (the hub's own data folder is readable through them), pane capture and
// transcripts (whatever was printed on a screen), providers / project secrets / audit log, and the task and unit execution
// logs (a phase prompt in them carries the turn token that POST /api/agent-signals accepts on its own).

import type { RouteKey } from './route';

/** A task key besides the operator; `conditional`: only for what is the task's own (the server gives the condition). */
export interface TaskAccess {
  operation: string;
  conditional?: true;
}

export type RouteAccess =
  /**
   * `always`: refused to a task key with AZITO_SCOPED_AUTH off too, by a preHandler (`true`) or by the route's own code.
   * `client`: a `read` client too, for a route that is not a plain read (the server declares it).
   */
  | { who: 'operator'; read?: true; task?: TaskAccess; always?: true | 'in-handler'; client?: { operation: string } }
  /** The key of a running conversation (MCP). The hub's operator passes the hook too: the route refuses it itself. */
  | { who: 'session-key' }
  /** The UI token itself: no registered client, whatever its scope. */
  | { who: 'ui-token' }
  /** No API token: the route checks something of its own, or protects nothing. */
  | { who: 'own-check'; check: 'none' | 'webhook-token' | 'turn-nonce' | 'signed-url' | 'ws-credential' | 'pairing-code' };

export type AccessKey = RouteKey | `WS /${string}`;

const operator = { who: 'operator' } as const;
/** The operator, and a `read` client. */
const readable = { who: 'operator', read: true } as const;
/** Refused to a task key with AZITO_SCOPED_AUTH off too. */
const operatorAlways = { who: 'operator', always: true } as const;
const uiToken = { who: 'ui-token' } as const;
const sessionKey = { who: 'session-key' } as const;
const open = { who: 'own-check', check: 'none' } as const;
const webhookToken = { who: 'own-check', check: 'webhook-token' } as const;
const turnNonce = { who: 'own-check', check: 'turn-nonce' } as const;
/** The URL carries a short-lived signed token; only an operator is given such a URL. */
const signedUrl = { who: 'own-check', check: 'signed-url' } as const;
/** The socket checks its `ticket` or `token` itself: the UI token or a client (a `read` client: `mode=events` only). */
const wsCredential = { who: 'own-check', check: 'ws-credential' } as const;
/** A device's first token: the pairing code is the credential. */
const pairingCode = { who: 'own-check', check: 'pairing-code' } as const;

export const routeAccess = {
  // auth
  'GET /api/auth/me': { who: 'operator', client: { operation: 'auth.me' } },
  'POST /api/pairing-codes': uiToken,
  'GET /api/pairing-codes/:id': uiToken,
  'POST /api/pairing/claim': pairingCode,
  // A ticket opens a socket, and a task key has none: the route refuses it itself.
  'POST /api/ws-ticket': { who: 'operator', always: 'in-handler', client: { operation: 'ws.ticket' } },
  // agent-activity
  'GET /api/agent-activity': readable,
  // actions (confirmations and to-dos)
  'GET /api/actions': operatorAlways,
  'GET /api/actions/:id': operatorAlways,
  'POST /api/threads/:id/actions': operatorAlways,
  'PATCH /api/actions/:id': operatorAlways,
  'POST /api/actions/:id/withdraw': operatorAlways,

  // held answers
  'POST /api/held-answers': operatorAlways,
  'GET /api/held-answers': operatorAlways,
  'POST /api/held-answers/:id/cancel': operatorAlways,
  'POST /api/held-answers/:id/dismiss': operatorAlways,

  // what waits for the user
  'GET /api/waiting-items': operatorAlways,
  'GET /api/waiting-items/:source/:itemId': operatorAlways,
  // agent-sessions (headless conversations)
  'GET /api/sessions': operatorAlways,
  'GET /api/threads': operatorAlways,
  'GET /api/threads/by-issue': operatorAlways,
  'GET /api/threads/:id': operatorAlways,
  'GET /api/threads/:id/changes': operatorAlways,
  'GET /api/threads/:id/activity': operatorAlways,
  'GET /api/threads/:id/marks': operatorAlways,
  'GET /api/threads/:id/batch-candidates': operatorAlways,
  'POST /api/threads/:id/workflow-runs': operatorAlways,
  'POST /api/threads/:id/workflow-runs/withdraw': operatorAlways,
  'GET /api/threads/:id/workflow-runs/:runId': operatorAlways,
  'POST /api/threads/:id/workflow-runs/preview': operatorAlways,
  'POST /api/threads/:id/workflow-runs/:runId/stop': operatorAlways,
  'POST /api/sessions': operatorAlways,
  'POST /api/threads': operatorAlways,
  'POST /api/threads/:id/archive': operatorAlways,
  'POST /api/threads/:id/conversations': operatorAlways,
  'POST /api/threads/:id/subthreads': operatorAlways,
  'POST /api/threads/:id/subthreads/from-issue': operatorAlways,
  'POST /api/threads/:id/unarchive': operatorAlways,
  'POST /api/sessions/trust': operatorAlways,
  'GET /api/sessions/:id': operatorAlways,
  'GET /api/sessions/:id/subagents': operatorAlways,
  'GET /api/sessions/:id/subagents/:agentId/entries': operatorAlways,
  'GET /api/sessions/:id/transcript': operatorAlways,
  'GET /api/sessions/:id/media-url': operatorAlways,
  'PATCH /api/sessions/:id': operatorAlways,
  'PATCH /api/threads/:id': operatorAlways,
  'POST /api/sessions/:id/turns': operatorAlways,
  'POST /api/sessions/:id/terminal': operatorAlways,
  'POST /api/sessions/:id/forks': operatorAlways,
  'GET /api/sessions/:id/fork-preview': operatorAlways,
  'POST /api/sessions/:id/chat': operatorAlways,
  'POST /api/sessions/:id/interrupt': operatorAlways,
  'POST /api/sessions/:id/confirm-stopped': operatorAlways,
  'POST /api/sessions/:id/requests/:requestId/answer': operatorAlways,
  'POST /api/sessions/:id/background/stop': operatorAlways,
  'POST /api/sessions/:id/archive': operatorAlways,
  'POST /api/sessions/:id/turns/:turnId/resolve': operatorAlways,
  // messages
  'GET /api/messages': operatorAlways,
  'GET /api/messages/overview': operatorAlways,
  'PUT /api/messages/enabled': operatorAlways,
  'GET /api/messages/whoami': operatorAlways,
  'GET /api/messages/peers': operatorAlways,
  'GET /api/messages/inbox': operatorAlways,
  'POST /api/messages': operatorAlways,
  'POST /api/messages/:id/read': operatorAlways,
  'POST /api/messages/:id/reply': operatorAlways,
  // mcp (the tools of a conversation's agent)
  'GET /api/mcp': sessionKey,
  'POST /api/mcp': sessionKey,
  // agent-signals
  'POST /api/agent-signals': turnNonce,
  // agent-watches
  'DELETE /api/agent-watches': operator,
  'GET /api/agent-watches': operator,
  'POST /api/agent-watches': operator,
  // agents
  'GET /api/agents': operator,
  // audit-log
  'GET /api/audit-log': operator,
  // browser
  'POST /api/browser/close-group': { who: 'operator', task: { operation: 'browser.close_group' } },
  'GET /api/browser/devtools': operator,
  'POST /api/browser/keepalive': operator,
  'POST /api/browser/open': { who: 'operator', task: { operation: 'browser.open' } },
  'GET /api/browser/status': operator,
  'POST /api/browser/stop': operator,
  // input-candidates
  'GET /api/input-candidates': operatorAlways,
  // clients
  'GET /api/clients': uiToken,
  'POST /api/clients': uiToken,
  'PATCH /api/clients/:id': uiToken,
  'POST /api/clients/:id/revoke': uiToken,
  'POST /api/clients/:id/token': uiToken,
  // debug
  'GET /api/debug/activity': operator,
  // devtools-fe
  'GET /devtools-fe/*': signedUrl,
  // files
  'GET /api/files/upload-settings': operator,
  'PUT /api/files/upload-settings': operatorAlways,
  // health
  'GET /api/health': open,
  // hooks
  'POST /api/hooks/tmux': webhookToken,
  // media
  'GET /api/media/*': signedUrl,
  // notifications
  'POST /api/notifications/subscribe': operator,
  'POST /api/notifications/test': operator,
  'DELETE /api/notifications/unsubscribe': operator,
  'GET /api/notifications/vapid-public-key': operator,
  // operations
  'GET /api/operations': readable,
  // phase-prompts
  'GET /api/phase-prompts': operator,
  'GET /api/phase-prompts/:phase': { who: 'operator', task: { operation: 'phase-prompts.render', conditional: true } },
  'PUT /api/phase-prompts/:phase': operator,
  // projects
  'GET /api/projects': readable,
  'POST /api/projects': operator,
  'DELETE /api/projects/:id': operator,
  'GET /api/projects/:id': readable,
  'PUT /api/projects/:id': operator,
  'POST /api/projects/:id/import-issue': operator,
  'GET /api/projects/:id/remote-issues': operator,
  'GET /api/projects/:id/remote-issues/:number': operator,
  'GET /api/projects/:id/remote-issues/search': operator,
  'GET /api/projects/:id/remote-pulls': operator,
  'GET /api/projects/:id/remote-pulls/:number': operator,
  'POST /api/projects/:id/repositories': operator,
  'PUT /api/projects/:id/repositories/:rid': operatorAlways,
  'DELETE /api/projects/:id/repositories/:rid': operator,
  'POST /api/projects/:id/repositories/bulk': operator,
  'GET /api/projects/:id/secrets': operator,
  'POST /api/projects/:id/secrets': operator,
  'DELETE /api/projects/:id/secrets/:name': operator,
  'GET /api/projects/:id/servers': readable,
  'DELETE /api/projects/:id/servers/:serverName': operator,
  'PUT /api/projects/:id/servers/:serverName': operator,
  'POST /api/projects/:id/servers/:serverName/clone-local': operator,
  'GET /api/projects/:id/servers/:serverName/discover-repositories': operator,
  'GET /api/projects/:id/storage': operator,
  'DELETE /api/projects/:id/storage/:filename': operator,
  'GET /api/projects/:id/storage/:filename/raw': operator,
  'GET /api/projects/:id/storage/:filename/url': operator,
  'POST /api/projects/:id/storage/bucket': operator,
  'GET /api/projects/:id/storage/content': operator,
  'PUT /api/projects/:id/storage/content': operator,
  'POST /api/projects/:id/storage/delete': operator,
  'GET /api/projects/:id/storage/entries': operator,
  'PATCH /api/projects/:id/storage/entries': operator,
  'POST /api/projects/:id/storage/folders': operator,
  'GET /api/projects/:id/storage/media-url': operator,
  'POST /api/projects/:id/storage/move': operator,
  'GET /api/projects/:id/storage/object': operator,
  'PUT /api/projects/:id/storage/object': operator,
  'GET /api/projects/:id/storage/stat': operator,
  'GET /api/projects/:id/storage/status': operator,
  'POST /api/projects/:id/storage/upload': { who: 'operator', task: { operation: 'storage.upload', conditional: true } },
  'GET /api/projects/:id/windows': readable,
  'POST /api/projects/:id/windows': operator,
  'POST /api/projects/:id/windows/session': operator,
  // providers
  'GET /api/providers': operator,
  'POST /api/providers': operator,
  'DELETE /api/providers/:id': operator,
  'PUT /api/providers/:id': operator,
  'POST /api/providers/:id/test': operator,
  'GET /api/providers/models/:type': operator,
  // repository-candidates
  'GET /api/repository-candidates': operator,
  // server-info
  'GET /api/server-info/base-urls': operator,
  // servers
  'GET /api/servers': readable,
  'POST /api/servers': operator,
  'DELETE /api/servers/:name': operator,
  'GET /api/servers/:name': readable,
  'PUT /api/servers/:name': operator,
  'PUT /api/servers/:name/max-chats': operatorAlways,
  'POST /api/servers/:name/agent/install': operator,
  'POST /api/servers/:name/agent/uninstall': operatorAlways,
  'POST /api/servers/:name/apply-tmux-config': operator,
  'GET /api/servers/:name/branches': operator,
  'GET /api/servers/:name/directories': operator,
  'POST /api/servers/:name/directories': operator,
  'GET /api/servers/:name/discover-repositories': operator,
  'GET /api/servers/:name/editor-uri': operator,
  'DELETE /api/servers/:name/files': operator,
  'GET /api/servers/:name/files': operator,
  'PATCH /api/servers/:name/files': operator,
  'POST /api/servers/:name/files': operator,
  'GET /api/servers/:name/files/binary': operator,
  'PUT /api/servers/:name/files/binary': operator,
  'GET /api/servers/:name/files/content': operator,
  'PUT /api/servers/:name/files/content': operator,
  'GET /api/servers/:name/files/download': operator,
  'GET /api/servers/:name/files/media-url': operator,
  'GET /api/servers/:name/files/search': operator,
  'POST /api/servers/:name/files/upload': operator,
  'POST /api/servers/:name/files/upload/check': operator,
  'POST /api/servers/:name/files/upload/directory': operator,
  'GET /api/servers/:name/git/commits': operator,
  'GET /api/servers/:name/git/diff': operator,
  'GET /api/servers/:name/git/worktrees': operator,
  'POST /api/servers/:name/harness/install': operator,
  'POST /api/servers/:name/install-browser-runtime': operator,
  'GET /api/servers/:name/install-misao': operator,
  'POST /api/servers/:name/install-misao': operatorAlways,
  'GET /api/servers/:name/install-status': operator,
  'POST /api/servers/:name/install-tmux': operator,
  'POST /api/servers/:name/isolation/doctor': operator,
  'POST /api/servers/:name/mux/focus': operator,
  'POST /api/servers/:name/mux/windows/:ref/kill': operator,
  'POST /api/servers/:name/mux/windows/:ref/panes': operator,
  'DELETE /api/servers/:name/mux/windows/:ref/panes/:ordinal': operator,
  'GET /api/servers/:name/mux/windows/:ref/panes/:ordinal/capture': operator,
  'PUT /api/servers/:name/mux/windows/:ref/panes/:ordinal/rename': operator,
  'POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/send-keys': operator,
  'POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/unzoom': operator,
  'POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/zoom': operator,
  'POST /api/servers/:name/mux/windows/:ref/panes/open': operator,
  'PUT /api/servers/:name/mux/windows/:ref/rename': operator,
  'POST /api/servers/:name/mux/workspaces': operator,
  'DELETE /api/servers/:name/mux/workspaces/:workspace': operator,
  'PUT /api/servers/:name/mux/workspaces/:workspace/rename': operator,
  'POST /api/servers/:name/mux/workspaces/:workspace/windows': operator,
  'DELETE /api/servers/:name/panes/:target': operator,
  'GET /api/servers/:name/panes/:target/capture': operator,
  'PUT /api/servers/:name/panes/:target/rename': operator,
  'POST /api/servers/:name/panes/:target/send-keys': operator,
  'POST /api/servers/:name/panes/:target/unzoom': operator,
  'POST /api/servers/:name/panes/:target/zoom': operator,
  'GET /api/servers/:name/resources': readable,
  'GET /api/servers/:name/sessions': readable,
  'POST /api/servers/:name/sessions': operator,
  'DELETE /api/servers/:name/sessions/:session': operator,
  'PUT /api/servers/:name/sessions/:session/rename': operator,
  'POST /api/servers/:name/sessions/:session/windows': operator,
  'POST /api/servers/:name/sessions/:session/windows/:window/panes': operator,
  'DELETE /api/servers/:name/ssh-fingerprint': operator,
  'GET /api/servers/:name/status': readable,
  'POST /api/servers/:name/update-misao': operatorAlways,
  'DELETE /api/servers/:name/windows/:target': operator,
  'PUT /api/servers/:name/windows/:target/rename': operator,
  'GET /api/servers/resources': readable,
  // settings
  'GET /api/settings/resource-guard': operator,
  'PUT /api/settings/resource-guard': operator,
  // what the screen of a headless conversation looks up and attaches
  'GET /api/sessions/start-folders': operatorAlways,
  'GET /api/threads/:id/note': operatorAlways,
  'GET /api/threads/:id/note/versions': operatorAlways,
  'GET /api/threads/:id/note/versions/:version': operatorAlways,
  'PUT /api/threads/:id/note': operatorAlways,
  'GET /api/threads/:id/artifacts': operatorAlways,
  'GET /api/sessions/:id/files': operatorAlways,
  'POST /api/sessions/:id/attachments': operatorAlways,
  // sidekicks
  'GET /api/sidekicks': { who: 'operator', task: { operation: 'sidekicks.list' } },
  'POST /api/sidekicks': operator,
  'DELETE /api/sidekicks/:name': operator,
  'GET /api/sidekicks/:name': { who: 'operator', task: { operation: 'sidekicks.render', conditional: true } },
  'PUT /api/sidekicks/:name': operator,
  // storage
  'GET /api/storage/settings': operator,
  'PUT /api/storage/settings': operator,
  // supervisors
  'GET /api/supervisors': operator,
  // system
  'GET /api/system/db': operator,
  'POST /api/system/db/confirm': operatorAlways,
  'GET /api/system/misao': operator,
  'POST /api/system/misao/install': operatorAlways,
  'POST /api/system/misao/start': operatorAlways,
  'POST /api/system/misao/update': operatorAlways,
  'POST /api/system/update': operatorAlways,
  'GET /api/system/update/channel': operator,
  'PUT /api/system/update/channel': operator,
  'GET /api/system/update/progress': operator,
  'GET /api/system/update/status': operator,
  'GET /api/system/update/versions': operator,
  // tasks
  'GET /api/tasks': readable,
  'POST /api/tasks': operator,
  'DELETE /api/tasks/:id': operator,
  'GET /api/tasks/:id': { who: 'operator', read: true, task: { operation: 'tasks.detail', conditional: true } },
  'PUT /api/tasks/:id': operator,
  'POST /api/tasks/:id/answer': operator,
  'POST /api/tasks/:id/approve-execution': operator,
  'POST /api/tasks/:id/archive': operator,
  'POST /api/tasks/:id/children': { who: 'operator', task: { operation: 'tasks.children.create', conditional: true } },
  'GET /api/tasks/:id/execution-approval': operator,
  'GET /api/tasks/:id/health': operator,
  'GET /api/tasks/:id/logs': operator,
  'POST /api/tasks/:id/recover-session': operator,
  'POST /api/tasks/:id/restore': operator,
  'POST /api/tasks/:id/retry': operator,
  'GET /api/tasks/:id/runs': { who: 'operator', read: true, task: { operation: 'tasks.detail', conditional: true } },
  'GET /api/tasks/:id/windows': readable,
  'POST /api/tasks/:id/windows': operator,
  // thread references
  'GET /api/threads/:id/references': operatorAlways,
  'POST /api/threads/:id/references': operatorAlways,
  'DELETE /api/threads/:id/references/:referenceId': operatorAlways,
  'PATCH /api/threads/:id/references/:referenceId': operatorAlways,
  // transcripts
  'GET /api/transcripts': operator,
  'GET /api/transcripts/:agent/:id': operator,
  'POST /api/transcripts/:agent/:id/input': operator,
  'GET /api/transcripts/:agent/:id/panes': operator,
  'POST /api/transcripts/:agent/:id/signal': operator,
  'GET /api/transcripts/:sessionId': operator,
  'POST /api/transcripts/:sessionId/input': operator,
  'GET /api/transcripts/:sessionId/panes': operator,
  'GET /api/transcripts/resolve-window': operator,
  'POST /api/transcripts/window-input': operator,
  'POST /api/transcripts/window-signal': operator,
  'GET /api/transcripts/windows/:windowId/subagents': operator,
  'GET /api/transcripts/windows/:windowId/subagents/:agentId/entries': operator,
  // unit-types
  'GET /api/unit-types': readable,
  // units
  'GET /api/units': readable,
  'POST /api/units': operator,
  'DELETE /api/units/:id': operator,
  'GET /api/units/:id': readable,
  'PUT /api/units/:id': operator,
  'POST /api/units/:id/approve-plan': operator,
  'POST /api/units/:id/execute': operator,
  'POST /api/units/:id/follow-up': operator,
  'GET /api/units/:id/logs': operator,
  'POST /api/units/:id/stop': operator,
  // usage
  'GET /api/usage': readable,
  // webhooks
  'POST /api/webhooks/agent-activity': webhookToken,
  'POST /api/webhooks/agent-done': webhookToken,
  'POST /api/webhooks/agent-interaction': webhookToken,
  'POST /api/webhooks/agent-subagent': webhookToken,
  // windows
  'DELETE /api/windows/:id': operator,
  'PUT /api/windows/:id': operator,
  'POST /api/windows/:id/attachments': operatorAlways,
  'GET /api/windows/:id/media-url': operator,
  'GET /api/windows/:id/files': operatorAlways,
  'GET /api/windows/:id/session': operatorAlways,
  'POST /api/windows/:id/session': operatorAlways,
  'POST /api/windows/:id/capture-panes': operator,
  'POST /api/windows/:id/capture-session': operator,
  'POST /api/windows/:id/focus': operator,
  'DELETE /api/windows/:id/kill': operator,
  'POST /api/windows/:id/launch-agent': operator,
  'POST /api/windows/:id/panes': operator,
  'DELETE /api/windows/:id/panes/:ordinal': operator,
  'GET /api/windows/:id/panes/:ordinal/capture': operator,
  'PUT /api/windows/:id/panes/:ordinal/rename': operator,
  'POST /api/windows/:id/panes/:ordinal/send-keys': operator,
  'POST /api/windows/:id/panes/:ordinal/unzoom': operator,
  'POST /api/windows/:id/panes/:ordinal/zoom': operator,
  'PUT /api/windows/:id/rename': operator,
  'POST /api/windows/:id/respawn': operator,
  'POST /api/windows/:id/sleep': operator,
  'GET /api/windows/activity-status': readable,
  'GET /api/windows/pane-loading-state': readable,
  // workers
  'GET /api/workers/models/:type': operator,
  'GET /api/workers/types': operator,
  // ws
  'WS /ws': wsCredential,
  'WS /ws/supervisor': webhookToken,
  // wiki
  'GET /api/wiki/status': operatorAlways,
  'GET /api/wiki/pages': operatorAlways,
  'GET /api/wiki/pages/:pageId': operatorAlways,
  'POST /api/wiki/pages/:pageId/review': operatorAlways,
  'POST /api/wiki/pages/:pageId/revert-to-seen': operatorAlways,
  'GET /api/wiki/search': operatorAlways,
  'POST /api/wiki/proposals': operatorAlways,
  'GET /api/wiki/proposals': operatorAlways,
  'GET /api/wiki/proposals/:id': operatorAlways,
  'POST /api/wiki/proposals/:id/apply': operatorAlways,
  'POST /api/wiki/proposals/:id/reject': operatorAlways,
  'GET /api/wiki/history': operatorAlways,
  'GET /api/wiki/operations/:id/diff': operatorAlways,
  'POST /api/wiki/operations/:id/revert': operatorAlways,
  'GET /api/wiki/settings': operatorAlways,
  'PUT /api/wiki/settings': operatorAlways,
  // execution-profiles
  'GET /api/execution-profiles': operatorAlways,
  'POST /api/execution-profiles': operatorAlways,
  'PUT /api/execution-profiles/:name': operatorAlways,
  'DELETE /api/execution-profiles/:name': operatorAlways,
  // automations
  'GET /api/automations': operatorAlways,
  'POST /api/automations': operatorAlways,
  'POST /api/automations/next-runs': operatorAlways,
  'GET /api/automations/repository-check': operatorAlways,
  'GET /api/automations/:id': operatorAlways,
  'PUT /api/automations/:id': operatorAlways,
  'DELETE /api/automations/:id': operatorAlways,
  'POST /api/automations/:id/preview': operatorAlways,
  'POST /api/automations/:id/enable': operatorAlways,
  'POST /api/automations/:id/disable': operatorAlways,
  'POST /api/automations/:id/trial/preview': operatorAlways,
  'POST /api/automations/:id/trial': operatorAlways,
  'GET /api/automations/:id/fires': operatorAlways,
  'POST /api/automations/:id/fires/:fireId/cancel': operatorAlways,
  // workflows
  'GET /api/workflows': operatorAlways,
  'GET /api/workflows/:name': operatorAlways,
} as const satisfies Record<AccessKey, RouteAccess>;
