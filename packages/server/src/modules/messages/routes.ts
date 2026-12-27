import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import { MessageError } from './ConversationMessage';
import type { MessageService } from './MessageService';

export interface MessageRouteOptions {
  messages: MessageService;
}

async function answer<T>(reply: FastifyReply, work: () => T): Promise<T | FastifyReply> {
  try {
    return work();
  } catch (err) {
    if (!(err instanceof MessageError)) throw err;
    return reply.status(err.status).send({ error: err.message, code: err.code });
  }
}

const messagesRoutes: FastifyPluginCallback<MessageRouteOptions> = (fastify, { messages }, done) => {
  const options = { preHandler: requireOperator('messages.manage') };

  registerRoute(fastify, 'GET /api/messages', async (request, reply) => answer(reply, () => messages.list(request.query.number)), options);
  registerRoute(fastify, 'PUT /api/messages/enabled', async (request, reply) => (
    answer(reply, () => messages.setEnabled(request.body.number, request.body.enabled))
  ), options);

  done();
};

export default messagesRoutes;
