import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { registerRoute } from '../../../shared/http/registerRoute';
import { ThreadError } from '../Thread';
import type { SqliteThreadReferenceRepository } from './SqliteThreadReferenceRepository';
import { ThreadReferenceError, type ThreadReferenceErrorCode } from './ThreadReference';

export interface ThreadReferenceRouteOptions {
  referenceRepo: Pick<SqliteThreadReferenceRepository, 'list' | 'add' | 'update' | 'remove'>;
  /** Called after a change made here, not for the ones that follow a task or a run. */
  changed: (threadId: number) => void;
}

const STATUS: Record<ThreadReferenceErrorCode, 400 | 404 | 409> = {
  reference_not_found: 404,
  automatic_reference: 409,
  reference_limit: 409,
  invalid_target: 400,
  target_not_found: 400,
  self_reference: 400,
};

function statusOf(err: unknown): 400 | 404 | 409 | null {
  if (err instanceof ThreadReferenceError) return STATUS[err.code];
  if (err instanceof ThreadError && err.code === 'thread_not_found') return 404;
  if (err instanceof ThreadError && err.code === 'thread_archived') return 409;
  return null;
}

/** A refusal becomes its status and `{ error, code }`; anything else goes to the app's error handler. */
function answer<T>(reply: FastifyReply, work: () => T): T | FastifyReply {
  try {
    return work();
  } catch (err) {
    const status = statusOf(err);
    if (status === null) throw err;
    const { message, code } = err as ThreadError | ThreadReferenceError;
    return reply.status(status).send({ error: message, code });
  }
}

const threadReferenceRoutes: FastifyPluginCallback<ThreadReferenceRouteOptions> = (fastify, { referenceRepo, changed }, done) => {
  const options = { preHandler: requireOperator('threads.references') };

  registerRoute(fastify, 'GET /api/threads/:id/references', async (request, reply) => (
    answer(reply, () => referenceRepo.list(Number(request.params.id)))
  ), options);

  registerRoute(fastify, 'POST /api/threads/:id/references', async (request, reply) => answer(reply, () => {
    const threadId = Number(request.params.id);
    const { reference, created, changed: written } = referenceRepo.add(threadId, request.body, { kind: 'operator' });
    if (written) changed(threadId);
    if (created) void reply.status(201);
    return { reference, created };
  }), options);

  registerRoute(fastify, 'PATCH /api/threads/:id/references/:referenceId', async (request, reply) => answer(reply, () => {
    const threadId = Number(request.params.id);
    const updated = referenceRepo.update(threadId, Number(request.params.referenceId), request.body);
    if (updated.changed) changed(threadId);
    return updated.reference;
  }), options);

  registerRoute(fastify, 'DELETE /api/threads/:id/references/:referenceId', async (request, reply) => answer(reply, () => {
    const threadId = Number(request.params.id);
    referenceRepo.remove(threadId, Number(request.params.referenceId));
    changed(threadId);
    return { ok: true as const };
  }), options);

  done();
};

export default threadReferenceRoutes;
