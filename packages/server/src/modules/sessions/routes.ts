import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import { ResourceExhaustedError, resourceCheckBody } from '../servers/resources/ResourceGuard';
import { replyHostReadError } from '../transcripts/readResponse';
import type { AdoptWindow } from './AdoptWindow';
import { SessionError } from './Session';
import type { SessionForks } from './SessionForks';
import type { SessionHandoff } from './SessionHandoff';
import type { SessionService } from './SessionService';
import type { SessionTranscript } from './SessionTranscript';

export interface SessionRouteOptions {
  sessionService: SessionService;
  handoff: SessionHandoff;
  adoption: AdoptWindow;
  forks: SessionForks;
  transcript: SessionTranscript;
}

type Answered<T> = T | FastifyReply;

/** A refusal of the service becomes its status and `{ error, code }`; anything else goes to the app's error handler. */
async function answer<T>(reply: FastifyReply, work: () => T | Promise<T>): Promise<Answered<T>> {
  try {
    return await work();
  } catch (err) {
    // Refused before anything was written down, as where a window is made.
    if (err instanceof ResourceExhaustedError) return reply.status(409).send({ error: 'insufficient_resources', resources: err.status });
    if (!(err instanceof SessionError)) throw err;
    return reply.status(err.status).send({ error: err.message, code: err.code, ...err.details });
  }
}

const sessionRoutes: FastifyPluginCallback<SessionRouteOptions> = (fastify, { sessionService, handoff, adoption, transcript, forks }, done) => {
  // A conversation runs an agent with no permission prompts on the hub's machine: a task token is refused in compat mode too.
  const options = { preHandler: requireOperator('sessions.manage') };

  registerRoute(fastify, 'GET /api/sessions', async (request, reply) => answer(reply, () => {
    const { projectId, archived } = request.query;
    return sessionService.list({ projectId: projectId ? Number(projectId) : undefined, archived: archived === 'true' });
  }), options);

  registerRoute(fastify, 'POST /api/sessions', async (request, reply) => answer(reply, async () => {
    const { projectId, serverName, cwd, taskId, model, effort, permissionMode, requestId } = request.body;
    const session = await sessionService.create({
      projectId, serverName, cwd: cwd ?? null, taskId: taskId ?? null, model: model ?? null, effort: effort ?? null,
      permissionMode: permissionMode ?? 'bypassPermissions', requestId,
    });
    void reply.status(201);
    return session;
  }), options);

  registerRoute(fastify, 'POST /api/sessions/trust', async (request, reply) => answer(reply, async () => {
    const { projectId, serverName, path } = request.body;
    await sessionService.trust(projectId, serverName, path);
    return { trusted: true as const };
  }), options);

  registerRoute(fastify, 'GET /api/sessions/:id', async (request, reply) => answer(reply, () => sessionService.detail(Number(request.params.id))), options);

  registerRoute(fastify, 'GET /api/sessions/:id/transcript', async (request, reply) => answer(reply, async () => {
    const { conversation, offset, before } = request.query;
    if (offset !== undefined && before !== undefined) throw new SessionError(400, 'invalid_request', 'Cannot specify both offset and before');
    const paging = { offset: offset === undefined ? undefined : Number(offset), before: before === undefined ? undefined : Number(before) };
    try {
      return await transcript.read(Number(request.params.id), { conversation, ...paging });
    } catch (err) {
      return replyHostReadError(err, reply);
    }
  }), options);

  registerRoute(fastify, 'PATCH /api/sessions/:id', async (request, reply) => answer(reply, () => sessionService.update(Number(request.params.id), request.body)), options);

  registerRoute(fastify, 'POST /api/sessions/:id/forks', async (request, reply) => answer(reply, async () => {
    const { requestId, entryUuid, title, cwd } = request.body;
    const fork = await forks.create(Number(request.params.id), { requestId, entryUuid, title: title ?? null, cwd: cwd ?? null });
    void reply.status(201);
    return sessionService.summary(fork.id);
  }), options);

  registerRoute(fastify, 'GET /api/sessions/:id/fork-preview', async (request, reply) => answer(reply, () => (
    forks.preview(Number(request.params.id))
  )), options);

  registerRoute(fastify, 'POST /api/sessions/:id/terminal', async (request, reply) => answer(reply, () => (
    handoff.toTerminal(Number(request.params.id), request.body?.endSchedules ?? false)
  )), options);

  registerRoute(fastify, 'POST /api/sessions/:id/chat', async (request, reply) => answer(reply, async () => {
    const id = Number(request.params.id);
    await handoff.toChat(id, { end: request.body.end ?? false, endSeen: request.body.endSeen ?? null, conversation: request.body.conversation ?? null, seen: request.body.seen ?? null });
    return sessionService.detail(id).session;
  }), options);

  registerRoute(fastify, 'GET /api/windows/:id/session', async (request, reply) => answer(reply, () => (
    adoption.preview(Number(request.params.id), Number(request.query.projectId))
  )), options);

  registerRoute(fastify, 'POST /api/windows/:id/session', async (request, reply) => answer(reply, async () => {
    const { projectId, permissionMode, end, endSeen, conversation, seen, draft } = request.body;
    const id = await adoption.move(Number(request.params.id), {
      projectId, permissionMode, draft: draft ?? null, end: end ?? false, endSeen: endSeen ?? null, conversation: conversation ?? null, seen: seen ?? null,
    });
    void reply.status(201);
    return sessionService.detail(id).session;
  }), options);

  registerRoute(fastify, 'POST /api/sessions/:id/turns', async (request, reply) => answer(reply, async () => {
    const { turn, duplicate, resourceCheckSkipped } = await sessionService.send(Number(request.params.id), { ...request.body, kind: 'typed' });
    void reply.status(202);
    return { turn, duplicate, ...resourceCheckBody(resourceCheckSkipped) };
  }), options);

  registerRoute(fastify, 'POST /api/sessions/:id/interrupt', async (request, reply) => answer(reply, () => sessionService.interrupt(Number(request.params.id))), options);

  registerRoute(fastify, 'POST /api/sessions/:id/requests/:requestId/answer', async (request, reply) => answer(reply, () => (
    sessionService.answer(Number(request.params.id), Number(request.params.requestId), request.body, null)
  )), options);

  registerRoute(fastify, 'POST /api/sessions/:id/confirm-stopped', async (request, reply) => answer(reply, () => (
    sessionService.confirmStopped(Number(request.params.id), request.body.launches)
  )), options);

  registerRoute(fastify, 'POST /api/sessions/:id/background/stop', async (request, reply) => answer(reply, () => (
    sessionService.stopBackground(Number(request.params.id), request.body.taskId)
  )), options);

  registerRoute(fastify, 'POST /api/sessions/:id/archive', async (request, reply) => answer(reply, async () => {
    await sessionService.archive(Number(request.params.id), request.body?.endSchedules ?? false);
    return { archived: true as const };
  }), options);

  registerRoute(fastify, 'POST /api/sessions/:id/turns/:turnId/resolve', async (request, reply) => answer(reply, () => (
    sessionService.resolve(Number(request.params.id), Number(request.params.turnId), request.body)
  )), options);

  done();
};

export default sessionRoutes;
