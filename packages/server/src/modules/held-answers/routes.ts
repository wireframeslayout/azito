import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import { HeldAnswerError } from './HeldAnswer';
import type { HeldAnswerService } from './HeldAnswerService';

export interface HeldAnswerRouteOptions {
  heldAnswerService: HeldAnswerService;
}

/** A refusal becomes its status and `{ error, code }`; anything else goes to the app's error handler. */
async function answer<T>(reply: FastifyReply, work: () => T): Promise<T | FastifyReply> {
  try {
    return work();
  } catch (err) {
    if (!(err instanceof HeldAnswerError)) throw err;
    return reply.status(err.status).send({ error: err.message, code: err.code, ...(err.item && { item: err.item }) });
  }
}

const heldAnswerRoutes: FastifyPluginCallback<HeldAnswerRouteOptions> = (fastify, { heldAnswerService }, done) => {
  // An answer is the user's: a task key or a conversation's key is refused in compat mode too.
  const options = { preHandler: requireOperator('held_answers.manage') };

  registerRoute(fastify, 'POST /api/held-answers', async (request, reply) => answer(reply, () => {
    const { answer: held, created } = heldAnswerService.hold(request.body, request.principal!);
    void reply.status(created ? 201 : 200);
    return held;
  }), options);

  registerRoute(fastify, 'GET /api/held-answers', async (_request, reply) => answer(reply, () => heldAnswerService.list()), options);

  registerRoute(fastify, 'POST /api/held-answers/:id/cancel', async (request, reply) => answer(reply, () => (
    heldAnswerService.cancel(request.params.id)
  )), options);

  registerRoute(fastify, 'POST /api/held-answers/:id/dismiss', async (request, reply) => answer(reply, () => (
    heldAnswerService.dismiss(request.params.id)
  )), options);

  done();
};

export default heldAnswerRoutes;
