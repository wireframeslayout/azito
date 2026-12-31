/** Deleting a project while something of it is being started. */
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { mapAppError } from '../../../app/mapAppError';
import { closeProjectForDeletion } from '../../../app/projectClosing';
import { NOTHING_TO_CLEAR } from '../../../app/testing/nothingToClear';
import {
  asked, execution, gate, harness, newThread, runCount, setUp, starter, tearDown, threads, whileResourcesAreMeasured,
} from '../../../app/testing/workflowStartHarness';
import projectsRoutes, { type ProjectsRouteOptions } from '../../projects/routes';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';

beforeEach(setUp);
afterEach(tearDown);

const stopByTaskId = vi.fn(() => false);

async function server() {
  const projectRepo = new SqliteProjectRepository(harness.db, new SqliteWindowRepository(harness.db));
  const remove = vi.spyOn(projectRepo, 'delete').mockImplementation(() => undefined);
  const tasks = new SqliteTaskRepository(harness.db, new SqliteTaskTokenRepository(harness.db));
  const app = Fastify();
  app.setErrorHandler((err, _request, reply) => {
    const mapped = mapAppError(err);
    return mapped ? reply.status(mapped.status).send(mapped.body) : reply.send(err);
  });
  const closeProject = closeProjectForDeletion({ gate, runner: execution.runner, tasks, threads, executions: { stopByTaskId, startSettled: async () => null }, ...NOTHING_TO_CLEAR });
  await app.register(projectsRoutes, { projectRepo, closeProject } as unknown as ProjectsRouteOptions);
  return { app, remove, delete: () => app.inject({ method: 'DELETE', url: '/api/projects/1' }) };
}

/** The thread's lock, held as by a start that is still bringing its worker up. */
async function held(threadId: number): Promise<() => void> {
  let release!: () => void;
  await new Promise<void>((taken) => {
    void gate.withThreadLock(threadId, () => new Promise<void>((resolve) => { release = resolve; taken(); }));
  });
  return release;
}

describe('deleting a project', { timeout: 180_000 }, () => {
  it('stops the Unit executions of its tasks and does not wait for a thread without a workflow run', async () => {
    const threadId = newThread();
    const letGo = await held(threadId);
    const { delete: deleteProject, remove } = await server();

    const answer = await Promise.race([deleteProject(), new Promise((resolve) => setTimeout(() => resolve('waited'), 3000))]);
    letGo();

    expect(answer).toMatchObject({ statusCode: 200 });
    expect(stopByTaskId).toHaveBeenCalledWith(threadId);
    expect(remove).toHaveBeenCalledWith(1);
  });

  it('answers a second deletion with 409 project_closing', async () => {
    const reopen = await gate.closeProject(1, () => false);
    const { delete: deleteProject } = await server();

    const answer = await deleteProject();
    reopen();

    expect([answer.statusCode, answer.json().code]).toEqual([409, 'project_closing']);
  });

  it('opens the project again when reading its threads fails', async () => {
    const threadId = newThread();

    vi.spyOn(threads, 'list').mockImplementationOnce(() => { throw new Error('read failed'); });

    await expect(gate.closeProject(1, () => true)).rejects.toThrow('read failed');

    await expect(gate.withActive(threadId, () => 'started')).resolves.toBe('started');
  });

  it('writes no first run of a thread whose start was under way', async () => {
    const threadId = newThread();
    const preview = await starter.preview(threadId, asked());
    const { delete: deleteProject } = await server();
    let reopen!: () => void;
    whileResourcesAreMeasured(() => { void gate.closeProject(1, () => false).then((open) => { reopen = open; }); });

    await expect(starter.start(threadId, { ...asked(), fingerprint: preview.fingerprint!, requestId: randomUUID() }))
      .rejects.toMatchObject({ code: 'project_closing' });
    reopen();

    expect(runCount(threadId)).toBe(0);
    await deleteProject();
  });
});
