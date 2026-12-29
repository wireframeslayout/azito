import type { FastifyInstance, FastifyReply } from 'fastify';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { registerRoute } from '../../../shared/http/registerRoute';
import { ThreadError } from '../Thread';
import { ThreadNoteError } from './ThreadNote';
import type { ThreadNote, ThreadNoteVersion } from './ThreadNote';
import type { ThreadNoteService } from './ThreadNoteService';

function noteView(note: ThreadNoteVersion): Omit<ThreadNoteVersion, 'threadId'>;
function noteView(note: ThreadNote): Omit<ThreadNote, 'threadId'>;
function noteView({ body, version, updatedBy, updatedAt }: ThreadNote | ThreadNoteVersion) {
  return { body, version, updatedBy, updatedAt };
}

export interface ThreadNoteRouteOptions {
  notes: ThreadNoteService;
}

function errorResponse(reply: FastifyReply, err: unknown): FastifyReply | undefined {
  if (err instanceof ThreadError) {
    if (err.code === 'thread_not_found') return reply.status(404).send({ error: 'thread_not_found', code: err.code });
    if (err.code === 'thread_archived') return reply.status(409).send({ error: 'thread_archived', code: err.code });
  }
  if (err instanceof ThreadNoteError) {
    if (err.code === 'note_changed' && err.note) {
      return reply.status(409).send({ error: 'note_changed', code: 'note_changed', note: noteView(err.note) });
    }
    if (err.code === 'note_version_not_found') return reply.status(404).send({ error: 'note_version_not_found', code: err.code });
    if (err.code === 'invalid_note') return reply.status(400).send({ error: 'invalid_note', code: err.code });
  }
  return undefined;
}

async function answer<T>(reply: FastifyReply, work: () => T | Promise<T>): Promise<T | FastifyReply> {
  try {
    return await work();
  } catch (err) {
    const response = errorResponse(reply, err);
    if (response) return response;
    throw err;
  }
}

export default async function threadNoteRoutes(fastify: FastifyInstance, { notes }: ThreadNoteRouteOptions): Promise<void> {
  const preHandler = requireOperator('threads.notes');

  registerRoute(fastify, 'GET /api/threads/:id/note', async (request, reply) => answer(reply, () => noteView(notes.find(Number(request.params.id)))), { preHandler });
  registerRoute(fastify, 'GET /api/threads/:id/note/versions', async (request, reply) => answer(reply, () => (
    notes.listVersions(Number(request.params.id)).map(({ version, updatedBy, updatedAt }) => ({ version, updatedBy, updatedAt }))
  )), { preHandler });
  registerRoute(fastify, 'GET /api/threads/:id/note/versions/:version', async (request, reply) => answer(reply, () => (
    noteView(notes.findVersion(Number(request.params.id), Number(request.params.version)))
  )), { preHandler });
  registerRoute(fastify, 'PUT /api/threads/:id/note', async (request, reply) => answer(reply, () => {
    const threadId = Number(request.params.id);
    const { body, baseVersion } = request.body;
    return noteView(notes.write(threadId, { body, baseVersion }, { kind: 'operator' }));
  }), { preHandler, bodyLimit: 2 * 1024 * 1024 });
}
