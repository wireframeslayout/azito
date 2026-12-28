import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { asPaneHandle } from '@azito/shared';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import { recordAuditBestEffort } from '../../shared/audit/recordAuditBestEffort';
import { requireOperator } from '../../shared/auth/requireOperator';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { registerRoute } from '../../shared/http/registerRoute';
import type { PaneHandleResolver } from '../operations/PaneHandleResolver';
import { MessageError, formatNumber, type MessageSentDetails } from './ConversationMessage';
import type { MessageService } from './MessageService';

export interface MessageRouteOptions {
  messages: MessageService;
  paneHandleResolver: Pick<PaneHandleResolver, 'resolveWindowByPaneHandle'>;
  auditLogService: Pick<AuditLogService, 'record'>;
  /** The server's name through the alias table, as the hooks resolve it. */
  resolveServerName(serverName: string): string;
}

async function answer<T>(reply: FastifyReply, work: () => T | Promise<T>): Promise<T | FastifyReply> {
  try {
    return await work();
  } catch (err) {
    if (!(err instanceof MessageError)) throw err;
    return reply.status(err.status).send({ error: err.message, code: err.code });
  }
}

/** Records that a message was written: canonical numbers and the text length only, never its body. */
function auditSent(auditLogService: Pick<AuditLogService, 'record'>, principal: Principal | undefined, details: MessageSentDetails): void {
  if (!details.created) return;
  const actor = principal ?? OPERATOR_PRINCIPAL;
  recordAuditBestEffort(auditLogService, {
    actorClass: actor.class,
    actorId: actor.id ?? null,
    event: 'message.sent',
    detail: {
      from: formatNumber(details.fromNumber),
      to: formatNumber(details.toNumber),
      textLength: details.textLength,
    },
  });
}

const messagesRoutes: FastifyPluginCallback<MessageRouteOptions> = (fastify, { messages, paneHandleResolver, auditLogService, resolveServerName }, done) => {
  const options = { preHandler: requireOperator('messages.manage') };

  registerRoute(fastify, 'GET /api/messages', async (request, reply) => answer(reply, () => messages.list(request.query.number, {
    ...(request.query.with !== undefined && { with: request.query.with }),
    ...(request.query.ids !== undefined && { ids: request.query.ids.split(',') }),
  })), options);
  registerRoute(fastify, 'GET /api/messages/overview', async (request, reply) => (
    answer(reply, () => messages.overview(request.query.number, new Date(request.query.since)))
  ), options);
  registerRoute(fastify, 'PUT /api/messages/enabled', async (request, reply) => (
    answer(reply, () => messages.setEnabled(request.body.number, request.body.enabled))
  ), options);
  registerRoute(fastify, 'GET /api/messages/whoami', async (request, reply) => answer(reply, async () => {
    const serverName = resolveServerName(request.query.server);
    const resolved = await paneHandleResolver.resolveWindowByPaneHandle(serverName, asPaneHandle(request.query.pane));
    if (!resolved) throw new MessageError(404, 'conversation_not_found', 'No conversation at this pane');
    // Only the first pane of a window carries the window's number; a split pane is not a conversation of its own.
    if (resolved.ordinal !== 1) throw new MessageError(404, 'pane_has_no_number', '分けたペインからは使えません');
    return messages.whoami(resolved.windowId);
  }), options);
  registerRoute(fastify, 'GET /api/messages/peers', async (request, reply) => (
    answer(reply, () => messages.peersByNumber(request.query.as))
  ), options);
  registerRoute(fastify, 'GET /api/messages/inbox', async (request, reply) => (
    answer(reply, () => messages.inbox(request.query.as))
  ), options);
  registerRoute(fastify, 'POST /api/messages', async (request, reply) => answer(reply, () => {
    const sent = messages.sendByNumber(request.body.from, {
      to: request.body.to,
      text: request.body.text,
      ...(request.body.id !== undefined && { id: request.body.id }),
    });
    auditSent(auditLogService, request.principal, sent);
    return { id: sent.id, state: sent.state, wakes: sent.wakes };
  }), options);
  registerRoute(fastify, 'POST /api/messages/:id/read', async (request, reply) => (
    answer(reply, () => messages.readByNumber(request.body.as, request.params.id))
  ), options);
  registerRoute(fastify, 'POST /api/messages/:id/reply', async (request, reply) => answer(reply, () => {
    const sent = messages.replyByNumber(request.body.from, request.params.id, {
      text: request.body.text,
      ...(request.body.id !== undefined && { id: request.body.id }),
    });
    auditSent(auditLogService, request.principal, sent);
    return { id: sent.id, state: sent.state, wakes: sent.wakes };
  }), options);

  done();
};

export default messagesRoutes;
