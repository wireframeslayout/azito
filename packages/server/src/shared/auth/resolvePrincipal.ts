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

/**
 * Resolves the single `request.principal` every route sees (Issue #28
 * design v3 §1). A task-token-shaped Authorization header is checked
 * against task_tokens and, if valid, wins outright — it never falls through
 * to the UI token check (a malformed/revoked task token must fail closed,
 * not silently degrade into "maybe this was a UI token"). Client tokens follow
 * the same rule.
 */
export function resolvePrincipal(
  authHeader: string | undefined,
  deps: {
    verifyUiToken: (authHeader: string | undefined) => boolean;
    taskTokenRepo: TaskTokenVerifier;
    clients: ClientTokenVerifier;
  },
): Principal | null {
  const taskToken = parseTaskTokenHeader(authHeader);
  if (taskToken) {
    return deps.taskTokenRepo.verify(taskToken.taskId, taskToken.secret) ? { class: 'task', id: taskToken.taskId } : null;
  }
  const clientToken = clientTokenFormat.parseHeader(authHeader);
  if (clientToken) return deps.clients.authenticate(clientToken.subjectId, clientToken.secret);
  return deps.verifyUiToken(authHeader) ? { class: 'operator' } : null;
}
