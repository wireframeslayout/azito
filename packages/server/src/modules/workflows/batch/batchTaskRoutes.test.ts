// The task routes while a batch holds sub-threads: the hub's own routes over the coordinator of the harness.
import { randomUUID } from 'crypto';
import path from 'path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { childRuns, item, setUpBatch, startBatch, started, sub, tearDownBatch } from '../../../app/testing/batchHarness';
import { asked, execution, fixture, gate, harness, newThread, starter } from '../../../app/testing/workflowStartHarness';
import { noAutomation } from '../../../app/testing/noAutomation';
import { mapAppError } from '../../../app/mapAppError';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import { RemoteWorktreeService } from '../../git/RemoteWorktreeService';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { SqliteExecutionLogRepository } from '../../tasks/SqliteExecutionLogRepository';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { TaskCleanupService, type TaskCleanupDeps } from '../../tasks/TaskCleanupService';
import tasksRoutes, { type TasksRouteOptions } from '../../tasks/routes';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { ThreadConversations } from '../../threads/ThreadConversations';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import workflowRunRoutes from '../start/workflowRunRoutes';
import { FolderGuard } from '../../tasks/FolderGuard';

beforeEach(() => setUpBatch(2));
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

async function request(method: 'DELETE' | 'PUT', taskId: number, payload?: object): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const app = Fastify();
  app.addHook('onRequest', async (asked) => { asked.principal = OPERATOR_PRINCIPAL; });
  app.setErrorHandler((err, _asked, reply) => {
    const mapped = mapAppError(err);
    return mapped ? reply.status(mapped.status).send(mapped.body) : reply.send(err);
  });
  const windows = new SqliteWindowRepository(harness.db);
  const options = {
    taskRepo: new SqliteTaskRepository(harness.db, new SqliteTaskTokenRepository(harness.db)),
    serverRepo: harness.serverRepo,
    worktreeServiceFactory: { create: (transport: never) => new RemoteWorktreeService(transport) },
    transportFactory: harness.transportFactory,
    projectServerRepo: new SqliteProjectServerRepository(harness.db),
    projectRepo: new SqliteProjectRepository(harness.db, windows),
    muxDriverRegistry: { resolve: () => { throw new Error('a workflow run has no window'); } },
    windowRepo: windows,
    logRepo: new SqliteExecutionLogRepository(harness.db),
    taskTempFiles: new TaskTempFiles(path.join(fixture.root, 'temp'), process.platform === 'win32' ? 'win32' : 'linux'),
    executeTaskUseCase: { stopByTaskId: () => false, stopSettled: async () => null },
    threadArchiveService: { hasOpenConversations: () => false },
    threadGate: gate,
    deleteThread: noAutomation,
    threadConversations: new ThreadConversations(harness.db),
    stopStepRuns: (id: number) => execution.runner.stopAndLetGo(id),
    folders: new FolderGuard(harness.db, async () => true),
  };
  await app.register(tasksRoutes, {
    ...options, taskCleanupService: new TaskCleanupService(options as unknown as TaskCleanupDeps),
  } as unknown as TasksRouteOptions);
  const answer = await app.inject({ method, url: `/api/tasks/${taskId}`, ...(payload && { payload }) });
  await app.close();
  return { statusCode: answer.statusCode, body: answer.json() };
}

const exists = (taskId: number): boolean => harness.db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(taskId) !== undefined;

describe('the task routes beside a batch', { timeout: 120_000 }, () => {
  it('refuses to delete or archive a sub-thread the batch holds, naming the parent', async () => {
    const parent = newThread();
    const a = sub(parent, 'a');
    await startBatch(parent, [item(a)]);
    await started(a);

    const refusal = { statusCode: 409, body: { code: 'owned_by_batch', parentThreadId: parent } };
    expect(await request('DELETE', a)).toMatchObject(refusal);
    expect(await request('PUT', a, { status: 'archived' })).toMatchObject(refusal);
    const app = Fastify();
    app.addHook('onRequest', async (asked_) => { asked_.principal = OPERATOR_PRINCIPAL; });
    app.setErrorHandler((err, _asked, reply) => {
      const mapped = mapAppError(err);
      return mapped ? reply.status(mapped.status).send(mapped.body) : reply.send(err);
    });
    await app.register(workflowRunRoutes, { starter });
    const start = await app.inject({
      method: 'POST', url: `/api/threads/${a}/workflow-runs`,
      payload: { ...asked(), fingerprint: '0'.repeat(64), requestId: randomUUID() },
    });
    expect({ statusCode: start.statusCode, body: start.json() }).toMatchObject(refusal);
    await app.close();
    expect(exists(a)).toBe(true);
    expect(childRuns(a)[0].status).toBe('running');
  });

  it('does not delete a sub-thread a batch took while it was being deleted', async () => {
    const parent = newThread();
    const a = sub(parent, 'a');
    const cleanup = TaskCleanupService.prototype.cleanup;
    vi.spyOn(TaskCleanupService.prototype, 'cleanup').mockImplementationOnce(async function during(this: TaskCleanupService, ...args) {
      await startBatch(parent, [item(a)]);
      return cleanup.apply(this, args);
    });

    expect(await request('DELETE', a)).toMatchObject({ statusCode: 409, body: { code: 'owned_by_batch', parentThreadId: parent } });
    expect(exists(a)).toBe(true);
    await started(a);
  });

  it('stops the batch before it deletes the parent, and lets go of the sub-threads', async () => {
    const parent = newThread();
    const a = sub(parent, 'a');
    await startBatch(parent, [item(a)]);
    await started(a);

    expect((await request('DELETE', parent)).statusCode).toBe(200);
    expect(exists(parent)).toBe(false);
    expect(childRuns(a)[0].status).toBe('failed');
    expect(new SqliteRunRepository(harness.db).batchOwner(a)).toBeNull();
    expect(harness.db.prepare('SELECT COUNT(*) AS n FROM run_items').get()).toEqual({ n: 0 });
  });
});
