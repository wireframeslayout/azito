import type { FastifyReply, FastifyRequest } from 'fastify';
import { isOperatorEquivalent, type Principal } from './Principal';

type OperatorGuard = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

function operatorGuard(operation: string, accepts: (principal: Principal | undefined) => boolean): OperatorGuard {
  return async (request, reply) => {
    if (!accepts(request.principal)) {
      await reply.status(403).send({ error: 'operator_required', operation });
    }
  };
}

/**
 * Operations that can end every pane, hand a host its pane server or remove software from a host need an operator (the UI token or
 * an operator-scope client) in both auth modes: the global hook only enforces operator-only routes when AZITO_SCOPED_AUTH is on, and
 * in compat mode a task token passes it.
 */
export function requireOperator(operation: string): OperatorGuard {
  return operatorGuard(operation, isOperatorEquivalent);
}

/**
 * Managing who holds a credential needs the UI token itself: a registered client, whatever its scope, must not be able to register
 * further clients or re-issue another's token, so that revoking a leaked device really ends its access to the client registry.
 */
export function requireUiTokenOperator(operation: string): OperatorGuard {
  return operatorGuard(operation, (principal) => principal?.class === 'operator');
}
