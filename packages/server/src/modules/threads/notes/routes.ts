import type { FastifyInstance, FastifyReply } from 'fastify';
import { NotificationBus } from '../../notifications/NotificationBus';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { registerRoute } from '../../../shared/http/registerRoute';
import { ThreadError } from '../Thread';
import { ThreadGate } from '../ThreadGate';
import { SqliteThreadNoteRepository } from './SqliteThreadNoteRepository';
import { ThreadNoteError } from './ThreadNote';
import type { ThreadNoteVersion } from './ThreadNote';

const noteView = ({ body, version, updatedBy, updatedAt }: { body: string; version: number; updatedBy: { kind: 'operator'; id: null } | { kind: 'session'; id: number } | null; updatedAt: string | null }) => ({ body, version, updatedBy, updatedAt });
const versionView = ({ body, version, updatedBy, updatedAt }: ThreadNoteVersion) => ({ body, version, updatedBy, updatedAt });

export interface ThreadNoteRouteOptions {
  notes: SqliteThreadNoteRepository;
  threadGate: ThreadGate;
  notificationBus: NotificationBus;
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

export default async function threadNoteRoutes(fastify: FastifyInstance, { notes, threadGate, notificationBus }: ThreadNoteRouteOptions): Promise<void> {
  const preHandler = requireOperator('threads.notes');

  registerRoute(fastify, 'GET /api/threads/:id/note', async (request, reply) => answer(reply, () => noteView(notes.find(Number(request.params.id)))), { preHandler });
  registerRoute(fastify, 'GET /api/threads/:id/note/versions', async (request, reply) => answer(reply, () => (
    notes.listVersions(Number(request.params.id)).map(({ version, updatedBy, updatedAt }) => ({ version, updatedBy, updatedAt }))
  )), { preHandler });
  registerRoute(fastify, 'GET /api/threads/:id/note/versions/:version', async (request, reply) => answer(reply, () => (
    versionView(notes.findVersion(Number(request.params.id), Number(request.params.version)))
  )), { preHandler });
  registerRoute(fastify, 'PUT /api/threads/:id/note', async (request, reply) => answer(reply, async () => {
    const threadId = Number(request.params.id);
    const { body, baseVersion } = request.body;
    return threadGate.withThreadLock(threadId, () => {
      const before = notes.find(threadId);
      const after = notes.write(threadId, { body, baseVersion }, { kind: 'operator', id: null });
      if (after.version > before.version) notificationBus.emit({ type: 'thread-note:updated', payload: { threadId, version: after.version } });
      return noteView(after);
    });
  }), { preHandler });
}
