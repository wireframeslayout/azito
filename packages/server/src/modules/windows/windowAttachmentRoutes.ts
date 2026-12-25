import type { FastifyBaseLogger, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import { AttachmentError } from './AttachmentError';
import { MAX_ATTACHMENT_BYTES, type AttachmentTarget, type WindowAttachmentService } from './WindowAttachmentService';

export interface WindowAttachmentRouteOptions {
  attachmentService: WindowAttachmentService;
}

function replyForAttachmentError(reply: FastifyReply, err: unknown, log: Pick<FastifyBaseLogger, 'warn'>): FastifyReply {
  if (!(err instanceof AttachmentError)) throw err;
  switch (err.reason) {
    case 'window_not_found': return reply.status(404).send({ error: 'window_not_found' });
    case 'session_not_found': return reply.status(404).send({ error: 'session_not_found' });
    case 'empty': return reply.status(400).send({ error: 'empty' });
    case 'too_large': return reply.status(413).send({ error: 'too_large', maxBytes: MAX_ATTACHMENT_BYTES });
    // The agent cannot say where its user's home is: it has to be updated, and nothing is guessed.
    case 'agent_outdated': return reply.status(501).send({ error: 'agent_outdated' });
    case 'unsafe_folder':
      // The paths and the host's own wording stay in the log: the client gets the problem as a code and words of its own.
      log.warn({ detail: err.detail, problem: err.problem }, 'attachment folder refused');
      return reply.status(409).send({ error: 'unsafe_folder', problem: err.problem });
  }
}

/** Operator only: the default-deny of the global hook, and `requireOperator` for compat mode, where that hook lets a task token through. */
const windowAttachmentRoutes: FastifyPluginCallback<WindowAttachmentRouteOptions> = (fastify, opts, done) => {
  const { attachmentService } = opts;

  /** One file of a multipart body, stored for the conversation `resolve` names; answers its absolute path on that host. */
  async function store(request: FastifyRequest, reply: FastifyReply, id: string, resolve: (id: number) => AttachmentTarget) {
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number <= 0) return reply.status(400).send({ error: 'Invalid id' });

    // Looked up before the body is read: a request for something that is not there must not make us read 25 MiB.
    let target: AttachmentTarget;
    try {
      target = resolve(number);
    } catch (err) {
      return replyForAttachmentError(reply, err, request.log);
    }

    const part = await request.file({ limits: { fileSize: MAX_ATTACHMENT_BYTES } });
    if (!part) return reply.status(400).send({ error: 'no_file' });
    let data: Buffer;
    try {
      data = await part.toBuffer();
    } catch (err) {
      // @fastify/multipart stops reading at the limit and rejects with this code.
      if ((err as { code?: unknown }).code === 'FST_REQ_FILE_TOO_LARGE') return reply.status(413).send({ error: 'too_large', maxBytes: MAX_ATTACHMENT_BYTES });
      throw err;
    }

    try {
      return await attachmentService.store(target, part.filename, data, request.log);
    } catch (err) {
      return replyForAttachmentError(reply, err, request.log);
    }
  }

  const options = { preHandler: requireOperator('windows.attachment') };
  registerRoute(fastify, 'POST /api/windows/:id/attachments', async (request, reply) => (
    store(request, reply, request.params.id, (id) => attachmentService.resolveTarget(id))
  ), options);
  registerRoute(fastify, 'POST /api/sessions/:id/attachments', async (request, reply) => (
    store(request, reply, request.params.id, (id) => attachmentService.resolveSessionTarget(id))
  ), options);

  done();
};

export default windowAttachmentRoutes;
