import type { FastifyPluginCallback } from 'fastify';
import { registerRoute } from '../../shared/http/registerRoute';
import type { SqliteRunRepository } from './SqliteRunRepository';

export interface RunsRouteOptions {
  runRepo: Pick<SqliteRunRepository, 'list'>;
  /** Asked of the task module by the composition root: runs know a task by its number only. */
  taskExists: (taskId: number) => boolean;
}

const runsRoutes: FastifyPluginCallback<RunsRouteOptions> = (fastify, opts, done) => {
  registerRoute(fastify, 'GET /api/tasks/:id/runs', async (request, reply) => {
    const taskId = Number(request.params.id);
    if (!opts.taskExists(taskId)) return reply.status(404).send({ error: 'Task not found' });
    return opts.runRepo.list(taskId);
  }, {
    // A task key reads its own task's runs, as it reads its own task.
    condition: (principal, request) => principal.id === Number((request.params as { id: string }).id),
  });
  done();
};

export default runsRoutes;
