import type { FastifyPluginCallback } from 'fastify';
import { AttachmentError, MAX_ATTACHMENT_BYTES, type WindowAttachmentService } from './WindowAttachmentService';

export interface WindowAttachmentRouteOptions {
  attachmentService: WindowAttachmentService;
}

/** Operator only (no `config.auth`: default-deny). */
const windowAttachmentRoutes: FastifyPluginCallback<WindowAttachmentRouteOptions> = (fastify, opts, done) => {
  // ── POST /api/windows/:id/attachments ── multipart, one file. Stored in the host's temp folder; answers its absolute path.
  fastify.post<{ Params: { id: string } }>('/api/windows/:id/attachments', async (request, reply) => {
    const windowId = Number(request.params.id);
    if (!Number.isSafeInteger(windowId) || windowId <= 0) return reply.status(400).send({ error: 'Invalid window id' });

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
      return await opts.attachmentService.store(windowId, part.filename, data, request.log);
    } catch (err) {
      if (!(err instanceof AttachmentError)) throw err;
      if (err.reason === 'window_not_found') return reply.status(404).send({ error: 'window_not_found' });
      if (err.reason === 'empty') return reply.status(400).send({ error: 'empty' });
      return reply.status(413).send({ error: 'too_large', maxBytes: MAX_ATTACHMENT_BYTES });
    }
  });

  done();
};

export default windowAttachmentRoutes;
