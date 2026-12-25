import type { Principal } from './Principal';
import { parseTaskTokenHeader } from './taskTokenFormat';
import { createCapabilityTokenFormat } from './capabilityTokenFormat';

/** Minimal shape resolvePrincipal needs — satisfied by ITaskTokenRepository without importing modules/ from shared/. */
export interface TaskTokenVerifier {
  verify(taskId: number, secret: string): boolean;
}

/** Satisfied by modules/clients' ClientService; a revoked or unknown token resolves to null. */
export interface ClientTokenVerifier {
  authenticate(clientId: number, secret: string): Principal | null;
}

export const clientTokenFormat = createCapabilityTokenFormat('client');

/** Satisfied by modules/mcp's SessionKeyService; a key that is revoked, expired or of an ended conversation resolves to null. */
export interface SessionKeyVerifier {
  authenticate(keyId: number, secret: string): Principal | null;
}

export const sessionKeyFormat = createCapabilityTokenFormat('session');

/**
 * Resolves the single `request.principal` every route sees (Issue #28
 * design v3 §1). A task-token-shaped Authorization header is checked
 * against task_tokens and, if valid, wins outright — it never falls through
 * to the UI token check (a malformed/revoked task token must fail closed,
 * not silently degrade into "maybe this was a UI token"). Client tokens and
 * conversation keys follow the same rule.
 */
export function resolvePrincipal(
  authHeader: string | undefined,
  deps: {
    verifyUiToken: (authHeader: string | undefined) => boolean;
    taskTokenRepo: TaskTokenVerifier;
    clients: ClientTokenVerifier;
    sessionKeys: SessionKeyVerifier;
  },
): Principal | null {
  const taskToken = parseTaskTokenHeader(authHeader);
  if (taskToken) {
    return deps.taskTokenRepo.verify(taskToken.taskId, taskToken.secret) ? { class: 'task', id: taskToken.taskId } : null;
  }
  const clientToken = clientTokenFormat.parseHeader(authHeader);
  if (clientToken) return deps.clients.authenticate(clientToken.subjectId, clientToken.secret);
  const sessionKey = sessionKeyFormat.parseHeader(authHeader);
  if (sessionKey) return deps.sessionKeys.authenticate(sessionKey.subjectId, sessionKey.secret);
  return deps.verifyUiToken(authHeader) ? { class: 'operator' } : null;
}
