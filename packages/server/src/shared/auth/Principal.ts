// ─── Principal (claim-shaped authorization) ───
//
// Issue #28 Phase A: every authenticated request resolves to exactly one
// `Principal` before any route handler runs (see buildServer.ts's onRequest
// hook). Routes declare which principal classes/conditions they accept via
// route config metadata (see routeAuth.ts) instead of branching on URL
// prefixes.
//
// Deliberately NOT claim-encoded into the token itself (design v3 §1): a
// tmux pane cannot be handed a fresh signed claim after launch (env is only
// injected at window-creation time), so the token is an opaque capability
// reference and the server resolves its current permissions from
// task_tokens at request time. This keeps revocation (task status
// transition, task deletion) effective immediately, and keeps the door open
// for a future signed-claim token format without touching any route's auth
// declaration.

/**
 * Extension point (design v3 §1 note b): #62 will add a `trigger` class for
 * scheduled/webhook-originated actors, and future agent-to-agent
 * conversation support may add relationship-scoped principals. Adding a
 * class here is additive — existing route declarations that don't list it
 * keep defaulting to operator-only.
 */
export type PrincipalClass = 'operator' | 'task' | 'trigger' | 'runtime' | 'agent' | 'client' | 'session';

/** What a registered client (device) may do: everything an operator may except managing credentials, or read a fixed set of routes. */
export const CLIENT_SCOPES = ['operator', 'read'] as const;
export type ClientScope = (typeof CLIENT_SCOPES)[number];

/**
 * `id` is the class-specific subject identifier (task.id for class='task').
 * Omitted for classes without a meaningful single subject (operator today).
 * `scope` is carried by class='client' only (clients.id is its `id`). class='session' is the agent of a conversation
 * (sessions.id is its `id`, `projectId` the only project whose wiki it may use).
 */
export interface Principal {
  class: PrincipalClass;
  id?: number;
  scope?: ClientScope;
  projectId?: number;
}

/** A registered device that may only read: what a conversation said is kept from it. */
export function isReadClient(principal: Principal | undefined): boolean {
  return principal?.class === 'client' && principal.scope === 'read';
}

export const OPERATOR_PRINCIPAL: Principal = { class: 'operator' };

/** The UI token, or a client registered with the operator scope. Credential management asks for `class === 'operator'` instead. */
export function isOperatorEquivalent(principal: Principal | undefined): boolean {
  if (!principal) return false;
  return principal.class === 'operator' || (principal.class === 'client' && principal.scope === 'operator');
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by buildServer.ts's onRequest auth hook before any route handler runs. */
    principal?: Principal;
  }
}
