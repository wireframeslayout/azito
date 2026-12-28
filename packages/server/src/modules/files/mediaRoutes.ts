import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Readable } from 'node:stream';
import { SHOWN_IMAGE_TYPES } from '@azito/shared';
import { requireOperator } from '../../shared/auth/requireOperator';
import { sniffMediaType } from '../transcripts/media/sniffMediaType';
import { attachmentDisposition } from './attachmentDisposition';
import { MediaService, mediaType, type ConversationMediaPort } from './mediaService';
import { parseMediaRange } from './mediaRange';
import { registerRoute } from '../../shared/http/registerRoute';

type ConversationRead = Awaited<ReturnType<ConversationMediaPort['read']>>;

/**
 * A picture or file of a conversation is whatever somebody attached or an agent read: only the four image types told by
 * their content are sent as what they are, everything else as bytes to be saved, and nothing may run.
 */
function sendConversationMedia(reply: FastifyReply, read: ConversationRead): FastifyReply {
  if (!read.ok) return reply.status(read.status).send({ error: read.error });
  const sniffed = sniffMediaType(read.data);
  const shown = sniffed !== null && SHOWN_IMAGE_TYPES.has(sniffed);
  reply.header('Content-Type', shown ? sniffed : 'application/octet-stream')
    .header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'no-store').header('Content-Security-Policy', 'sandbox');
  if (!shown) reply.header('Content-Disposition', attachmentDisposition(read.name));
  return reply.send(read.data);
}

export function registerMediaRoutes(app: FastifyInstance, service: MediaService): void {
  registerRoute(app, 'GET /api/projects/:id/storage/media-url', async (request, reply) => {
    const projectId = Number(request.params.id);
    if (!Number.isSafeInteger(projectId) || projectId <= 0 || !request.query.key) return reply.status(400).send({ error: 'Invalid media target' });
    try { return { url: await service.issue({ kind: 'storage', projectId, key: request.query.key }) }; }
    catch { return reply.status(400).send({ error: 'Unable to open media' }); }
  });
  registerRoute(app, 'GET /api/servers/:name/files/media-url', async (request, reply) => {
    const projectId = Number(request.query.projectId);
    if (!Number.isSafeInteger(projectId) || projectId <= 0 || !request.query.path) return reply.status(400).send({ error: 'Invalid media target' });
    try { return { url: await service.issue({ kind: 'server', projectId, server: request.params.name, path: request.query.path }) }; }
    catch { return reply.status(400).send({ error: 'Unable to open media' }); }
  });
  const conversationUrl = async (reply: FastifyReply, scope: 'session' | 'window', id: string, mediaId: string) => {
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number <= 0) return reply.status(400).send({ error: 'Invalid media target' });
    try { return { url: await service.issue({ kind: 'conversation', scope, id: number, mediaId }) }; }
    catch { return reply.status(404).send({ error: 'media_gone' }); }
  };
  registerRoute(app, 'GET /api/sessions/:id/media-url', async (request, reply) => (
    conversationUrl(reply, 'session', request.params.id, request.query.mediaId)
  ), { preHandler: requireOperator('sessions.manage') });
  registerRoute(app, 'GET /api/windows/:id/media-url', async (request, reply) => (
    conversationUrl(reply, 'window', request.params.id, request.query.mediaId)
  ));
  registerRoute(app, 'GET /api/media/*', async (request, reply) => {
    const target = service.parse(request.params['*']);
    if (!target) return reply.status(401).send({ error: 'Unauthorized' });
    if (target.kind === 'conversation') return sendConversationMedia(reply, await service.conversations.read(target));
    try {
      const realPath = await service.validate(target);
      if (target.kind === 'server') {
        if (!realPath) throw new Error('Invalid media target');
        const file = await service.serverFile(target, realPath);
        const range = parseMediaRange(request.headers.range, file.buffer.length);
        reply.header('Accept-Ranges', 'bytes').header('Content-Type', mediaType(target.path)).header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'no-store');
        if (range.kind === 'invalid') return reply.status(416).header('Content-Range', `bytes */${file.buffer.length}`).send();
        if (range.kind === 'partial') return reply.status(206).header('Content-Range', `bytes ${range.start}-${range.end}/${file.buffer.length}`).send(file.buffer.subarray(range.start, range.end + 1));
        return reply.send(file.buffer);
      }
      const storage = service.storage(target.projectId);
      const path = service.storagePath(target);
      const stat = await storage.statMedia(path);
      const range = parseMediaRange(request.headers.range, stat.size);
      reply.header('Accept-Ranges', 'bytes').header('Content-Type', mediaType(target.key)).header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'no-store');
      if (range.kind === 'invalid') return reply.status(416).header('Content-Range', `bytes */${stat.size}`).send();
      if (stat.size === 0) return reply.header('Content-Length', 0).send();
      const stream = await storage.streamMedia(path, stat.etag, range.kind === 'partial' ? `bytes=${range.start}-${range.end}` : undefined) as Readable;
      reply.raw.on('close', () => stream.destroy());
      if (range.kind === 'partial') reply.status(206).header('Content-Range', `bytes ${range.start}-${range.end}/${stat.size}`).header('Content-Length', range.end - range.start + 1);
      else reply.header('Content-Length', stat.size);
      return reply.send(stream);
    } catch { return reply.status(404).send({ error: 'Unable to open media' }); }
  });
}
