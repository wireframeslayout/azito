import type { FastifyRequest } from 'fastify';
import { isOperatorEquivalent, type Principal, type PrincipalClass } from './Principal';
import { isClientReadRoute } from './clientReadRoutes';

/**
 * Declares which non-operator principal classes may reach a route, evaluated
 * by the onRequest hook (app/authHook.ts) via `evaluateRouteAuth()` below.
 *
 * Operators always pass regardless of this declaration (design v3 §4: "operator
 * は全部通る") — a route only needs this when it wants to allowlist a
 * *narrower* principal for a read it must serve without an operator token
 * (e.g. a task fetching its own phase prompt). A route with no `auth` config
 * at all defaults to operator-only (design v3 §4: default-deny).
 *
 * `condition` is where relationship checks live — e.g. "the task token's
 * task id matches :id in the URL". Extension point (design v3 §1 note b):
 * #62's trigger-class routes and future agent-to-agent relationship checks
 * (e.g. "task A may read task B because a link exists between them") are
 * new condition functions passed here, never inline
 * `if (principal.class === 'task' && ...)` branches spread across route
 * handlers.
 */
export interface RouteAuthRequirement {
  classes: PrincipalClass[];
  condition?: (principal: Principal, request: FastifyRequest) => boolean;
  /** Slug reported in the 403 body and audit log; defaults to `${method} ${routePath}`. */
  operation?: string;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: RouteAuthRequirement;
  }
}

/**
 * Principal classes that are refused outside what they are allowed in BOTH auth modes. AZITO_SCOPED_AUTH only softens the
 * rejection of the classes that existed before it (task panes relying on the old open API); a class added since has no such
 * history, so a rejection of it is always enforced. A conversation key (`session`) joins this set and is allowed only on the
 * routes that list it in `classes`.
 */
const STRICT_CLASSES: ReadonlySet<PrincipalClass> = new Set<PrincipalClass>(['client']);

export interface RouteAuthDecision {
  allowed: boolean;
  operation: string;
  /** A rejection must be answered with 403 even in compat mode. */
  enforced: boolean;
}

/**
 * Placeholder used in place of the raw request URL whenever no route
 * actually matched (`request.routeOptions.url` is undefined). Falling back
 * to `request.url` here would put a caller-controlled, query-string-bearing
 * value into the 403 body's `operation` field AND the audit log's dedup key
 * (Issue #28 third-party review finding: an unmatched-route probe could vary
 * its query string on every request to defeat AuditLogService's flood
 * dedup, which keys on the full JSON-serialized `detail`). A fixed literal
 * has no such variability.
 */
export const UNMATCHED_ROUTE = '<unmatched>';

/**
 * Single evaluation point for "may this principal reach this route" (design
 * v3 §1: "認可の判断構造は claim 評価と同型"). Called from the onRequest
 * hook after the principal has already been resolved from the
 * Authorization header — this function never touches request headers or
 * tokens itself.
 */
export function evaluateRouteAuth(principal: Principal, request: FastifyRequest): RouteAuthDecision {
  const requirement = request.routeOptions.config?.auth;
  const operation = requirement?.operation ?? `${request.routeOptions.method as string} ${request.routeOptions.url ?? UNMATCHED_ROUTE}`;
  return { allowed: isAllowed(principal, requirement, request), operation, enforced: STRICT_CLASSES.has(principal.class) };
}

function isAllowed(principal: Principal, requirement: RouteAuthRequirement | undefined, request: FastifyRequest): boolean {
  if (isOperatorEquivalent(principal)) return true;
  // A `read` client also reaches the routes that list `client` in their own declaration (who it is, a WebSocket ticket).
  if (principal.class === 'client' && principal.scope !== 'read') return false;
  if (principal.class === 'client' && isClientReadRoute(request.method, request.routeOptions.url)) return true;
  if (!requirement?.classes.includes(principal.class)) return false;
  return !requirement.condition || requirement.condition(principal, request);
}
