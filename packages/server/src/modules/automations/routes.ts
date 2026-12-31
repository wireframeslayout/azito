import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import type { Principal } from '../../shared/auth/Principal';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import { ThreadError } from '../threads/Thread';
import { AutomationError } from './Automation';
import type { AutomationPreview } from './AutomationPreview';
import type { AutomationService } from './AutomationService';

export interface AutomationRouteOptions {
  service: AutomationService;
  preview: AutomationPreview;
}

async function answer<T>(reply: FastifyReply, work: () => T | Promise<T>): Promise<T | FastifyReply> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof AutomationError) return reply.status(err.status).send({ error: err.message, code: err.code, ...err.details });
    // From making the thread, or from a project that is being deleted.
    if (err instanceof ThreadError) return reply.status(err.code === 'project_not_found' ? 404 : 409).send({ error: err.message, code: err.code });
    throw err;
  }
}

const actorOf = (request: FastifyRequest): Principal => request.principal as Principal;

const optionalId = (value: string | undefined): number | undefined => (value === undefined ? undefined : Number(value));

const automationRoutes: FastifyPluginCallback<AutomationRouteOptions> = (fastify, { service, preview }, done) => {
  const options = { preHandler: requireOperator('automations.manage') };

  registerRoute(fastify, 'GET /api/automations', async (request, reply) => answer(reply, () => ({
    automations: service.list({ projectId: optionalId(request.query.projectId), threadId: optionalId(request.query.threadId) }),
  })), options);

  registerRoute(fastify, 'POST /api/automations', async (request, reply) => answer(reply, async () => {
    const automation = await service.create(request.body, actorOf(request));
    reply.status(201);
    return automation;
  }), options);

  registerRoute(fastify, 'GET /api/automations/:id', async (request, reply) => (
    answer(reply, () => service.get(Number(request.params.id)))
  ), options);

  registerRoute(fastify, 'PUT /api/automations/:id', async (request, reply) => (
    answer(reply, () => service.update(Number(request.params.id), request.body, actorOf(request)))
  ), options);

  registerRoute(fastify, 'DELETE /api/automations/:id', async (request, reply) => answer(reply, () => {
    service.delete(Number(request.params.id), actorOf(request));
    return { ok: true as const };
  }), options);

  registerRoute(fastify, 'POST /api/automations/:id/preview', async (request, reply) => (
    answer(reply, () => preview.preview(Number(request.params.id), actorOf(request)))
  ), options);

  registerRoute(fastify, 'POST /api/automations/:id/enable', async (request, reply) => (
    answer(reply, () => service.enable(Number(request.params.id)))
  ), options);

  done();
};

export default automationRoutes;
