import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import type { Principal } from '../../shared/auth/Principal';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import { ThreadError } from '../threads/Thread';
import { WorkflowRunError } from '../workflows/start/WorkflowRunStarter';
import { AutomationError } from './Automation';
import type { AutomationPreview } from './AutomationPreview';
import type { AutomationService } from './AutomationService';
import type { AutomationTrial } from './AutomationTrial';

export interface AutomationRouteOptions {
  service: AutomationService;
  preview: AutomationPreview;
  trial: AutomationTrial;
}

/** How many fires a page holds when the caller does not say. */
const FIRES_PER_PAGE = 50;

async function answer<T>(reply: FastifyReply, work: () => T | Promise<T>): Promise<T | FastifyReply> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof AutomationError) return reply.status(err.status).send({ error: err.message, code: err.code, ...err.details });
    // A run of a fire that is not seen to have stopped, or could not be stopped.
    if (err instanceof WorkflowRunError) return reply.status(err.status).send({ error: err.message, code: err.code });
    // From making the thread, or from a project that is being deleted.
    if (err instanceof ThreadError) return reply.status(err.code === 'project_not_found' ? 404 : 409).send({ error: err.message, code: err.code });
    throw err;
  }
}

const actorOf = (request: FastifyRequest): Principal => request.principal as Principal;

const optionalId = (value: string | undefined): number | undefined => (value === undefined ? undefined : Number(value));

const automationRoutes: FastifyPluginCallback<AutomationRouteOptions> = (fastify, { service, preview, trial }, done) => {
  const options = { preHandler: requireOperator('automations.manage') };

  registerRoute(fastify, 'GET /api/automations', async (request, reply) => answer(reply, () => ({
    automations: service.list({ projectId: optionalId(request.query.projectId), threadId: optionalId(request.query.threadId) }),
  })), options);

  registerRoute(fastify, 'POST /api/automations', async (request, reply) => answer(reply, async () => {
    const automation = await service.create(request.body, actorOf(request));
    reply.status(201);
    return automation;
  }), options);

  registerRoute(fastify, 'POST /api/automations/next-runs', async (request, reply) => (
    answer(reply, () => ({ times: service.nextRuns(request.body) }))
  ), options);

  registerRoute(fastify, 'GET /api/automations/repository-check', async (request, reply) => answer(reply, async () => ({
    public: await service.isRepositoryPublic(Number(request.query.projectId), Number(request.query.repositoryId)),
  })), options);

  registerRoute(fastify, 'GET /api/automations/:id', async (request, reply) => (
    answer(reply, () => service.get(Number(request.params.id)))
  ), options);

  registerRoute(fastify, 'PUT /api/automations/:id', async (request, reply) => (
    answer(reply, () => service.update(Number(request.params.id), request.body, actorOf(request)))
  ), options);

  registerRoute(fastify, 'DELETE /api/automations/:id', async (request, reply) => answer(reply, async () => {
    await service.delete(Number(request.params.id), request.query.running, actorOf(request));
    return { ok: true as const };
  }), options);

  registerRoute(fastify, 'POST /api/automations/:id/trial/preview', async (request, reply) => (
    answer(reply, () => trial.preview(Number(request.params.id), request.body))
  ), options);

  registerRoute(fastify, 'POST /api/automations/:id/trial', async (request, reply) => answer(reply, async () => {
    const fire = await trial.start(Number(request.params.id), request.body, actorOf(request));
    reply.status(201);
    return { fire };
  }), options);

  registerRoute(fastify, 'GET /api/automations/:id/fires', async (request, reply) => answer(reply, () => {
    const { limit, before } = request.query;
    return service.fires(Number(request.params.id), limit === undefined ? FIRES_PER_PAGE : Number(limit), optionalId(before) ?? null);
  }), options);

  registerRoute(fastify, 'POST /api/automations/:id/fires/:fireId/cancel', async (request, reply) => answer(reply, async () => ({
    fire: await service.cancelFire(Number(request.params.id), Number(request.params.fireId), actorOf(request), request.query.state),
  })), options);

  registerRoute(fastify, 'POST /api/automations/:id/preview', async (request, reply) => (
    answer(reply, () => preview.preview(Number(request.params.id), actorOf(request)))
  ), options);

  registerRoute(fastify, 'POST /api/automations/:id/enable', async (request, reply) => (
    answer(reply, () => service.enable(Number(request.params.id), request.body.fingerprint, request.body.includeExisting === true, actorOf(request)))
  ), options);

  registerRoute(fastify, 'POST /api/automations/:id/disable', async (request, reply) => (
    answer(reply, () => service.disable(Number(request.params.id), request.body.running ?? 'keep', actorOf(request)))
  ), options);

  done();
};

export default automationRoutes;
