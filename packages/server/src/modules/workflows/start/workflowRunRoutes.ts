import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { answerUnlessGone } from '../../../shared/http/answerUnlessGone';
import { registerRoute } from '../../../shared/http/registerRoute';
import { ResourceExhaustedError } from '../../servers/resources/ResourceGuard';
import { ThreadError } from '../../threads/Thread';
import { MAX_RUN_SNAPSHOT_BYTES } from '../snapshot/RunSnapshotContent';
import { WorkflowRunError, type WorkflowRunStarter } from './WorkflowRunStarter';

export interface WorkflowRunRouteOptions {
  starter: WorkflowRunStarter;
}

async function answer<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof WorkflowRunError) {
      return reply.status(err.status).send({ error: err.message, code: err.code, ...(err.preview && { preview: err.preview }) });
    }
    if (err instanceof ResourceExhaustedError) return reply.status(409).send({ error: 'insufficient_resources', code: 'insufficient_resources', resources: err.status });
    if (err instanceof ThreadError) {
      return reply.status(err.code === 'thread_not_found' ? 404 : 409).send({ error: err.message, code: err.code });
    }
    throw err;
  }
}

/**
 * A list of sub-threads with long requests passes what a snapshot may hold before it passes the server's own limit, and
 * is then answered with that reason (`too_large`). Room for 50 requests of the longest in a script of 3 bytes a letter.
 */
const BODY_LIMIT = 4 * MAX_RUN_SNAPSHOT_BYTES;

const workflowRunRoutes: FastifyPluginCallback<WorkflowRunRouteOptions> = (fastify, { starter }, done) => {
  const options = { preHandler: requireOperator('threads.manage') };

  registerRoute(fastify, 'GET /api/threads/:id/batch-candidates', async (request, reply) => (
    answer(reply, async () => ({ items: starter.candidates(Number(request.params.id)) }))
  ), options);

  registerRoute(fastify, 'POST /api/threads/:id/workflow-runs/preview', async (request, reply) => (
    // One who changes a choice drops the preview under way: that is no failure to report.
    answerUnlessGone(reply, () => answer(reply, () => starter.preview(Number(request.params.id), request.body)))
  ), { ...options, bodyLimit: BODY_LIMIT });

  registerRoute(fastify, 'POST /api/threads/:id/workflow-runs', async (request, reply) => answer(reply, async () => {
    const run = await starter.start(Number(request.params.id), request.body);
    reply.status(201);
    return { run };
  }), { ...options, bodyLimit: BODY_LIMIT });

  registerRoute(fastify, 'POST /api/threads/:id/workflow-runs/withdraw', async (request, reply) => (
    answer(reply, () => starter.withdraw(Number(request.params.id), request.body.requestId))
  ), options);

  registerRoute(fastify, 'GET /api/threads/:id/workflow-runs/:runId', async (request, reply) => (
    answer(reply, async () => starter.progress(Number(request.params.id), Number(request.params.runId)))
  ), options);

  registerRoute(fastify, 'POST /api/threads/:id/workflow-runs/:runId/stop', async (request, reply) => answer(reply, async () => {
    await starter.stop(Number(request.params.id), Number(request.params.runId));
    return { ok: true as const };
  }), options);

  done();
};

export default workflowRunRoutes;
