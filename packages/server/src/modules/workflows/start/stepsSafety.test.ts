// What a workflow run leaves (its worktree, its branch, a conversation at work) is not removed, made again or worked
// beside by any way into the hub. With the hub's own cleanup, stop and archive, real git and real runner processes.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { KeyedMutex } from '../../../shared/keyedMutex';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import { RemoteWorktreeService } from '../../git/RemoteWorktreeService';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import { until } from '../../sessions/testing/sessionHarness';
import { SqliteExecutionLogRepository } from '../../tasks/SqliteExecutionLogRepository';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { ExecuteTaskUseCase } from '../../tasks/execution/ExecuteTaskUseCase';
import { unitWorktreeRules } from '../../tasks/execution/TaskWorktreeSetup';
import tasksRoutes, { type TasksRouteOptions } from '../../tasks/routes';
import { TaskCleanupService } from '../../tasks/TaskCleanupService';
import { TaskRestoreService } from '../../tasks/TaskRestoreService';
import { TaskThreadRunCloser } from '../../tasks/TaskThreadRunCloser';
import { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import { ThreadConversations } from '../../threads/ThreadConversations';
import { ThreadGate } from '../../threads/ThreadGate';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { recoverRuns } from '../steps/recovery/recoverRuns';
import { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import {
  asked, attach, begin, codes, execution, fixture, git, handedOver, harness, newThread, release, report, rowOf, rows, runs, setUp, starter,
  tearDown, threads, whileResourcesAreMeasured, worktreeOf,
} from '../../../app/testing/workflowStartHarness';

beforeEach(setUp);
afterEach(tearDown);

const taskRepo = (): SqliteTaskRepository => new SqliteTaskRepository(harness.db, new SqliteTaskTokenRepository(harness.db));

function cleanupService(): TaskCleanupService {
  return new TaskCleanupService({
    taskRepo: taskRepo(),
    serverRepo: harness.serverRepo,
    worktreeServiceFactory: { create: (transport) => new RemoteWorktreeService(transport) },
    transportFactory: harness.transportFactory,
    projectServerRepo: new SqliteProjectServerRepository(harness.db),
    projectRepo: new SqliteProjectRepository(harness.db, new SqliteWindowRepository(harness.db)),
    muxDriverRegistry: { resolve: () => { throw new Error('a workflow run has no window'); } } as never,
    windowRepo: new SqliteWindowRepository(harness.db),
    logRepo: new SqliteExecutionLogRepository(harness.db),
    taskTempFiles: new TaskTempFiles(path.join(fixture.root, 'temp'), process.platform === 'win32' ? 'win32' : 'linux'),
  });
}

function archiveService(): ThreadArchiveService {
  const closer = new TaskThreadRunCloser({
    taskRepo: taskRepo(),
    taskCleanupService: cleanupService(),
    executeTaskUseCase: { stopByTaskId: () => false },
    windowRepo: new SqliteWindowRepository(harness.db),
    log: { warn: () => {} },
    stopStepRuns: (taskId: number) => execution.runner.stopTask(taskId),
  } as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]);
  return new ThreadArchiveService(threads, closer, harness.sessions.putAway, new ThreadGate(threads, new KeyedMutex()));
}
const archive = (threadId: number) => archiveService().archive(threadId, OPERATOR_PRINCIPAL, { endConversations: true });

async function deleteTask(taskId: number): Promise<{ statusCode: number; code?: string }> {
  const app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = OPERATOR_PRINCIPAL; });
  await app.register(tasksRoutes, {
    taskRepo: taskRepo(),
    serverRepo: harness.serverRepo,
    worktreeServiceFactory: { create: (transport: never) => new RemoteWorktreeService(transport) },
    transportFactory: harness.transportFactory,
    projectServerRepo: new SqliteProjectServerRepository(harness.db),
    projectRepo: new SqliteProjectRepository(harness.db, new SqliteWindowRepository(harness.db)),
    muxDriverRegistry: { resolve: () => { throw new Error('a workflow run has no window'); } },
    windowRepo: new SqliteWindowRepository(harness.db),
    logRepo: new SqliteExecutionLogRepository(harness.db),
    taskTempFiles: new TaskTempFiles(path.join(fixture.root, 'temp'), process.platform === 'win32' ? 'win32' : 'linux'),
    executeTaskUseCase: { stopByTaskId: () => false },
    threadGate: new ThreadGate(threads, new KeyedMutex()),
    threadConversations: new ThreadConversations(harness.db),
    stopStepRuns: (id: number) => execution.runner.stopTask(id),
  } as unknown as TasksRouteOptions);
  const answer = await app.inject({ method: 'DELETE', url: `/api/tasks/${taskId}` });
  await app.close();
  return { statusCode: answer.statusCode, code: answer.json().code };
}

/** The hub's Unit execution, as far as it goes before anything of a Unit is needed. */
const unitExecution = (): ExecuteTaskUseCase => Object.assign(Object.create(ExecuteTaskUseCase.prototype) as object, {
  threadGate: new ThreadGate(threads, new KeyedMutex()),
  unitRepo: { findById: () => ({ id: 1 }) },
  taskRepo: taskRepo(),
  serverRepo: harness.serverRepo,
  transportFactory: harness.transportFactory,
  cannotResume: () => false,
}) as unknown as ExecuteTaskUseCase;

const branchOf = (worktree: string): string => git(worktree, 'branch', '--show-current').trim();
const branchExists = (branch: string): boolean => git(fixture.project, 'branch', '--list', branch).trim() !== '';
const threadOf = (taskId: number) => taskRepo().findThreadTask(taskId);

/** A run whose first step is at work in its worktree. */
async function working(more: Parameters<typeof begin>[1] = {}) {
  const threadId = newThread();
  const run = await begin(threadId, more);
  const row = await handedOver(run.id, 'plan');
  const worktree = worktreeOf(run.id);
  return { threadId, run, row, worktree, branch: branchOf(worktree) };
}

/** A run that was stopped, its worktree left behind. */
async function stopped(more: Parameters<typeof begin>[1] = {}) {
  const left = await working(more);
  await starter.stop(left.threadId, left.run.id);
  return left;
}

describe('1. a cleanup loses nothing of a workflow run', { timeout: 180_000 }, () => {
  it('archiving keeps a worktree with changes, says so, and the thread goes on in it once restored', async () => {
    const { threadId, worktree, branch } = await stopped();
    fs.writeFileSync(path.join(worktree, 'new.txt'), 'untracked');
    // A repository set to hide untracked files must not make them look like nothing.
    git(fixture.project, 'config', 'status.showUntrackedFiles', 'no');

    const kept = await archive(threadId);

    expect(fs.readFileSync(path.join(worktree, 'new.txt'), 'utf8')).toBe('untracked');
    expect(kept).toEqual([{ threadId, path: worktree, reason: 'it holds changes that are not committed' }]);
    await archiveService().unarchive(threadId);
    git(fixture.project, 'config', '--unset', 'status.showUntrackedFiles');
    const preview = await starter.preview(threadId, asked({ workspace: 'continue' }));
    expect(preview.problems).toEqual([]);
    expect(preview.target.continues).toEqual({ path: worktree, branch, uncommittedFiles: 1 });
  });

  it('archiving removes a clean worktree and keeps the branch with its commits', async () => {
    const { threadId, worktree, branch } = await stopped();
    git(worktree, 'commit', '--allow-empty', '-m', 'work of the run');

    expect(await archive(threadId)).toEqual([]);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(fixture.project, 'log', '-1', '--format=%s', branch).trim()).toBe('work of the run');
  });

  it('keeps a worktree on no branch, whose commits nothing else holds', async () => {
    const { threadId, worktree } = await stopped();
    git(worktree, 'checkout', '--detach');
    git(worktree, 'commit', '--allow-empty', '-m', 'on no branch');

    expect(await archive(threadId)).toEqual([{ threadId, path: worktree, reason: 'it is not on a branch' }]);
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('archiving a thread keeps the worktree of a subthread with changes', async () => {
    const parent = newThread();
    const child = threads.create({ title: 'child', projectId: 1, parentId: parent }).id;
    const run = await begin(child);
    await handedOver(run.id, 'plan');
    await starter.stop(child, run.id);
    fs.writeFileSync(path.join(worktreeOf(run.id), 'new.txt'), 'x');

    const kept = await archive(parent);
    expect(fs.existsSync(path.join(worktreeOf(run.id), 'new.txt'))).toBe(true);
    expect(kept.map((left) => left.threadId)).toEqual([child]);
  });

  it('deleting a task is refused while its worktree has changes, and removes only a clean one', async () => {
    const { threadId, worktree, branch } = await stopped();
    fs.writeFileSync(path.join(worktree, 'new.txt'), 'x');

    expect(await deleteTask(threadId)).toEqual({ statusCode: 409, code: 'worktree_has_changes' });
    expect(fs.existsSync(path.join(worktree, 'new.txt'))).toBe(true);
    expect(threadOf(threadId)).not.toBeNull();

    fs.rmSync(path.join(worktree, 'new.txt'));
    expect((await deleteTask(threadId)).statusCode).toBe(200);
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists(branch)).toBe(true);
  });
});

describe('2 and 9. a partner that is not seen to stop', { timeout: 180_000 }, () => {
  it('makes the stop say so, holds every new run off until a stop succeeds, also after a restart', async () => {
    const { threadId, run } = await working();
    const halt = vi.spyOn(harness.sessions.service, 'halt').mockRejectedValue(new Error('no answer from the runner'));

    await expect(starter.stop(threadId, run.id)).rejects.toMatchObject({ code: 'steps_still_running', message: expect.stringContaining('no answer') });
    // The row is cancelled already: a second stop asks the conversation again.
    await expect(starter.stop(threadId, run.id)).rejects.toMatchObject({ code: 'steps_still_running' });
    expect(halt.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(codes(await starter.preview(threadId, asked({ workspace: 'continue' })))).toContain('steps_still_running');
    await expect(unitExecution().execute(1, threadId)).rejects.toMatchObject({ name: 'StepsStillRunningError' });
    expect((await deleteTask(threadId)).code).toBe('steps_still_running');
    await expect(archive(threadId)).rejects.toThrow('no answer');
    expect(threads.find(threadId)!.archivedAt).toBeNull();
    expect(await execution.runner.stopProject(1)).not.toEqual([]);

    execution.close();
    attach();
    expect(codes(await starter.preview(threadId, asked({ workspace: 'continue' })))).toContain('steps_still_running');
    halt.mockRestore();
    await starter.stop(threadId, run.id);
    expect(codes(await starter.preview(threadId, asked({ workspace: 'continue' })))).not.toContain('steps_still_running');
  });

  it('is not started beside after the hub went away in the middle of a stop', async () => {
    const { threadId, run, row } = await working();
    const halt = vi.spyOn(harness.sessions.service, 'halt').mockImplementation(() => new Promise<void>(() => {}));
    void starter.stop(threadId, run.id).catch(() => undefined);
    await until(() => rows(run.id)[0].state === 'cancelled', 'the row to be cancelled');

    execution.close();
    attach();
    expect(codes(await starter.preview(threadId, asked({ workspace: 'continue' })))).toContain('steps_still_running');

    halt.mockRestore();
    await recoverRuns(execution.runner, new SqliteStepsRunStore(harness.db).recoverable(), () => {});
    await until(() => execution.runner.unstopped(threadId).length === 0, 'the recovery to stop it');
    expect(harness.sessions.service.detail(row.sessionId!).turns[0].state).toBe('interrupted');
  });
});

describe('3. a step is handed over only in the place that was shown', { timeout: 180_000 }, () => {
  it('refuses a start when the branch of the worktree to go on in changes while the resources are measured', async () => {
    const { threadId, worktree } = await stopped();
    const preview = await starter.preview(threadId, asked({ workspace: 'continue' }));
    whileResourcesAreMeasured(() => { git(worktree, 'checkout', '-b', 'elsewhere'); });

    await expect(starter.start(threadId, { ...asked({ workspace: 'continue' }), fingerprint: preview.fingerprint!, requestId: randomUUID() }))
      .rejects.toMatchObject({ code: 'workflow_changed' });
  });

  it('says nothing to the next step\'s conversation when the branch was changed under the run, and says why', async () => {
    const { threadId, run, row, worktree } = await working();
    report(row);
    release('plan');
    await until(() => rowOf(run.id, 'plan')!.state === 'confirm', 'the plan to wait');
    git(worktree, 'checkout', '-b', 'elsewhere');

    await execution.runner.confirm({ taskId: threadId, runId: run.id }, { stepId: 'plan', attempt: 1, rowIds: [row.id] }, { type: 'approve' });
    await until(() => rowOf(run.id, 'implement')?.state === 'confirm', 'the step to be left to a person');

    const next = harness.db.prepare("SELECT reason, command_id AS commandId FROM run_steps WHERE step_id = 'implement'").get() as { reason: string; commandId: string | null };
    expect(next).toEqual({ reason: expect.stringContaining('branch_changed'), commandId: null });
  });
});

describe('4. whether a Unit execution is under way', () => {
  it('is asked by the task, not by the Unit', () => {
    const useCase = Object.assign(Object.create(ExecuteTaskUseCase.prototype) as object, {
      runningExecutions: new Map([[99, [{ taskId: 5 }]]]),
    }) as unknown as ExecuteTaskUseCase;

    expect([useCase.isExecuting(5), useCase.isExecuting(99)]).toEqual([true, false]);
  });
});

describe('5 and 6. a Unit after a workflow run', { timeout: 180_000 }, () => {
  it('takes over neither the worktree nor the branch, and does not make that branch again', async () => {
    const { threadId, worktree, branch } = await stopped();
    git(worktree, 'commit', '--allow-empty', '-m', 'work of the run');
    git(fixture.project, 'worktree', 'remove', worktree);

    const unit = runs.start(threadId, { unitId: null, serverName: 'local' });

    const task = taskRepo().findByRun(unit)!;
    expect([task.worktreePath, task.worktreeBranch]).toEqual([null, null]);
    const slug = branch.slice(branch.indexOf(`-${threadId}-`) + `-${threadId}-`.length);
    const worktrees = new RemoteWorktreeService(harness.transportFactory.getTransport(harness.serverRepo.findByName('local')!));
    await expect(worktrees.create(fixture.project, threadId, slug, 'main', undefined, { path: task.worktreePath, branch: task.worktreeBranch },
      unitWorktreeRules(taskRepo().stepsHold(threadId)))).rejects.toThrow('was worked on by a workflow run');
    expect(git(fixture.project, 'log', '-1', '--format=%s', branch).trim()).toBe('work of the run');
  });

  it('does not make a kept branch again even when it holds nothing of its own', async () => {
    const { threadId, worktree, branch } = await stopped();
    git(fixture.project, 'worktree', 'remove', worktree);
    const slug = branch.slice(branch.indexOf(`-${threadId}-`) + `-${threadId}-`.length);
    const worktrees = new RemoteWorktreeService(harness.transportFactory.getTransport(harness.serverRepo.findByName('local')!));

    await expect(worktrees.create(fixture.project, threadId, slug, 'main', undefined, { path: null, branch: null },
      unitWorktreeRules(taskRepo().stepsHold(threadId)))).rejects.toThrow('was worked on by a workflow run');
    expect(branchExists(branch)).toBe(true);
  });

  it('is refused by every way in while the worktree is there, also with a Unit run that never started in between', async () => {
    const { threadId, worktree } = await stopped();
    fs.writeFileSync(path.join(worktree, 'kept.txt'), 'not committed');
    // What a Unit execution waiting for an approval leaves: a successor that has not started.
    const successor = runs.prepare(threadId);
    const before = harness.db.prepare('SELECT * FROM runs ORDER BY id').all();
    const kept = { name: 'RunWorktreeKeptError', path: worktree };

    await expect(unitExecution().execute(1, threadId)).rejects.toMatchObject(kept);
    await expect(unitExecution().followUp(1, threadId, 'go on')).rejects.toMatchObject(kept);
    await expect(unitExecution().resumeStateMachine(1, successor)).rejects.toMatchObject(kept);
    const restore = new TaskRestoreService({
      taskRepo: taskRepo(), serverRepo: harness.serverRepo, transportFactory: harness.transportFactory,
      threadGate: new ThreadGate(threads, new KeyedMutex()),
    } as unknown as ConstructorParameters<typeof TaskRestoreService>[0]);
    await expect(restore.restore(taskRepo().findById(threadId)!, { warn: () => {} })).rejects.toMatchObject(kept);

    expect(harness.db.prepare('SELECT * FROM runs ORDER BY id').all()).toEqual(before);
    expect(fs.readFileSync(path.join(worktree, 'kept.txt'), 'utf8')).toBe('not committed');
  });
});

describe('7. deleting a task with a run at work', { timeout: 180_000 }, () => {
  it('stops its conversation first', async () => {
    const { threadId, row, worktree, branch } = await working();

    expect((await deleteTask(threadId)).statusCode).toBe(200);

    expect(harness.sessions.service.detail(row.sessionId!).turns[0].state).toBe('interrupted');
    expect(threadOf(threadId)).toBeNull();
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists(branch)).toBe(true);
  });
});

describe('8. two threads on one branch', { timeout: 180_000 }, () => {
  it('puts only one of them on it', async () => {
    const two = [newThread(), newThread()];
    const bodies = await Promise.all(two.map(async (threadId) => ({
      ...asked({ workBranch: 'shared-work' }), fingerprint: (await starter.preview(threadId, asked({ workBranch: 'shared-work' }))).fingerprint!,
      requestId: randomUUID(),
    })));

    const started = await Promise.all(two.map((threadId, index) => starter.start(threadId, bodies[index])));
    await until(() => started.every((run) => rows(run.id)[0]?.state === 'confirm' || rows(run.id)[0]?.commandId !== null), 'both first steps');

    const said = started.map((run) => harness.db.prepare('SELECT state, reason FROM run_steps WHERE run_id = ?').get(run.id) as { state: string; reason: string | null });
    expect(said.filter((row) => row.state === 'confirm')).toEqual([{ state: 'confirm', reason: expect.stringContaining('branch_in_use') }]);
    expect(git(fixture.project, 'worktree', 'list').split('\n').filter((line) => line.includes('[shared-work]'))).toHaveLength(1);
    release('plan');
  });
});

describe('10. a branch name git does not take', { timeout: 180_000 }, () => {
  it('is refused before the start', async () => {
    const threadId = newThread();
    for (const workBranch of ['../x', 'a..b', 'a.lock']) {
      expect(codes(await starter.preview(threadId, asked({ workBranch })))).toEqual(['invalid_branch']);
    }
  });
});
