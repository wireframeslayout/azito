import type { FastifyPluginCallback } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import type { WorkflowLoader } from './WorkflowLoader';

export interface WorkflowsRouteOptions {
  loader: WorkflowLoader;
}

function projectIdOf(raw: string | undefined): number | undefined {
  return raw === undefined ? undefined : Number(raw);
}

const workflowsRoutes: FastifyPluginCallback<WorkflowsRouteOptions> = (fastify, opts, done) => {
  const preHandler = requireOperator('workflows');

  registerRoute(fastify, 'GET /api/workflows', async (request) =>
    opts.loader.list(projectIdOf(request.query.projectId)), { preHandler });

  registerRoute(fastify, 'GET /api/workflows/:name', async (request, reply) => {
    const lookup = opts.loader.get(request.params.name, projectIdOf(request.query.projectId));
    if (lookup.kind === 'not_found') {
      return reply.status(404).send({ error: 'Workflow not found', code: 'workflow_not_found' });
    }
    if (lookup.kind === 'broken') {
      return reply.status(409).send({ error: lookup.problem.reason, code: 'workflow_invalid' });
    }
    return { workflow: lookup.loaded, raw: lookup.raw };
  }, { preHandler });

  done();
};

export default workflowsRoutes;
