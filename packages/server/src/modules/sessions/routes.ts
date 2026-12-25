import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { registerRoute } from '../../shared/http/registerRoute';
import { resourceCheckBody } from '../servers/resources/ResourceGuard';
import { SessionError } from './Session';
import type { SessionService } from './SessionService';

export interface SessionRouteOptions {
  sessionService: SessionService;
}

type Answered<T> = T | FastifyReply;

/** A refusal of the service becomes its status and `{ error, code }`; anything else goes to the app's error handler. */
async function answer<T>(reply: FastifyReply, work: () => T | Promise<T>): Promise<Answered<T>> {
  try {
    return await work();
  } catch (err) {
    if (!(err instanceof SessionError)) throw err;
    return reply.status(err.status).send({ error: err.message, code: err.code, ...err.details });
  }
}

const sessionRoutes: FastifyPluginCallback<SessionRouteOptions> = (fastify, { sessionService }, done) => {
  registerRoute(fastify, 'GET /api/sessions', async (request, reply) => answer(reply, () => {
    const { projectId, archived } = request.query;
    return sessionService.list({ projectId: projectId ? Number(projectId) : undefined, archived: archived === 'true' });
  }));

  registerRoute(fastify, 'POST /api/sessions', async (request, reply) => answer(reply, async () => {
    const { projectId, serverName, cwd, taskId, model, effort, permissionMode } = request.body;
    const session = await sessionService.create({
      projectId, serverName, cwd: cwd ?? null, taskId: taskId ?? null, model: model ?? null, effort: effort ?? null,
      permissionMode: permissionMode ?? 'bypassPermissions',
    });
    void reply.status(201);
    return session;
  }));

  registerRoute(fastify, 'POST /api/sessions/trust', async (request, reply) => answer(reply, async () => {
    const { projectId, serverName, path } = request.body;
    await sessionService.trust(projectId, serverName, path);
    return { trusted: true as const };
  }));

  registerRoute(fastify, 'GET /api/sessions/:id', async (request, reply) => answer(reply, () => sessionService.detail(Number(request.params.id))));

  registerRoute(fastify, 'PATCH /api/sessions/:id', async (request, reply) => answer(reply, () => sessionService.update(Number(request.params.id), request.body)));

  registerRoute(fastify, 'POST /api/sessions/:id/turns', async (request, reply) => answer(reply, async () => {
    const { turn, duplicate, resourceCheckSkipped } = await sessionService.send(Number(request.params.id), request.body);
    void reply.status(202);
    return { turn, duplicate, ...resourceCheckBody(resourceCheckSkipped) };
  }));

  registerRoute(fastify, 'POST /api/sessions/:id/interrupt', async (request, reply) => answer(reply, () => sessionService.interrupt(Number(request.params.id))));

  registerRoute(fastify, 'POST /api/sessions/:id/archive', async (request, reply) => answer(reply, async () => {
    await sessionService.archive(Number(request.params.id));
    return { archived: true as const };
  }));

  registerRoute(fastify, 'POST /api/sessions/:id/turns/:turnId/resolve', async (request, reply) => answer(reply, () => (
    sessionService.resolve(Number(request.params.id), Number(request.params.turnId), request.body)
  )));

  done();
};

export default sessionRoutes;
