import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import { ThreadError } from '../threads/Thread';
import { ActionError } from './Action';
import type { ActionService } from './ActionService';

export interface ActionRouteOptions {
  actionService: ActionService;
}

/** A refusal becomes its status and `{ error, code }`; anything else goes to the app's error handler. */
async function answer<T>(reply: FastifyReply, work: () => T): Promise<T | FastifyReply> {
  try {
    return work();
  } catch (err) {
    if (err instanceof ActionError) return reply.status(err.status).send({ error: err.message, code: err.code, ...err.details });
    if (err instanceof ThreadError && (err.code === 'thread_not_found' || err.code === 'thread_archived')) {
      return reply.status(err.code === 'thread_not_found' ? 404 : 409).send({ error: err.message, code: err.code });
    }
    throw err;
  }
}

const actionRoutes: FastifyPluginCallback<ActionRouteOptions> = (fastify, { actionService }, done) => {
  // In compat mode too, a task key may not ask the user for a decision.
  const options = { preHandler: requireOperator('actions.manage') };

  registerRoute(fastify, 'GET /api/actions', async (request, reply) => answer(reply, () => {
    const { threadId, state } = request.query;
    return actionService.list({ threadId: threadId === undefined ? undefined : Number(threadId), state });
  }), options);

  registerRoute(fastify, 'GET /api/actions/:id', async (request, reply) => answer(reply, () => (
    actionService.require(Number(request.params.id))
  )), options);

  registerRoute(fastify, 'POST /api/threads/:id/actions', async (request, reply) => answer(reply, () => {
    const { action, created } = actionService.create(Number(request.params.id), request.body, { sessionId: null, runId: null });
    void reply.status(created ? 201 : 200);
    return action;
  }), options);

  registerRoute(fastify, 'PATCH /api/actions/:id', async (request, reply) => answer(reply, () => (
    actionService.edit(Number(request.params.id), request.body)
  )), options);

  registerRoute(fastify, 'POST /api/actions/:id/withdraw', async (request, reply) => answer(reply, () => (
    actionService.withdraw(Number(request.params.id), request.body.reason)
  )), options);

  done();
};

export default actionRoutes;
