// What a workflow run leaves (its worktree, its branch, a conversation at work) is not removed, made again or worked
// beside by any way into the hub. With the hub's own cleanup, stop and archive, real git and real runner processes.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { closeProjectForDeletion, conversationsOfOpenProjects } from '../../../app/projectClosing';
import { NOTHING_TO_CLEAR } from '../../../app/testing/nothingToClear';
import { KeyedMutex } from '../../../shared/keyedMutex';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import { RemoteWorktreeService } from '../../git/RemoteWorktreeService';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import { until, liveClaudes } from '../../sessions/testing/sessionHarness';
import { SqliteExecutionLogRepository } from '../../tasks/SqliteExecutionLogRepository';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { ExecuteTaskUseCase } from '../../tasks/execution/ExecuteTaskUseCase';
import { unitWorktreeRules } from '../../tasks/execution/TaskWorktreeSetup';
import projectsRoutes, { type ProjectsRouteOptions } from '../../projects/routes';
import serversRoutes, { type ServersRouteOptions } from '../../servers/routes';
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
  asked, attach, begin, codes, execution, fixture, gate, git, handedOver, harness, newThread, release, report, rowOf, rows, runs, setUp, starter,
  tearDown, threads, whileResourcesAreMeasured, worktreeOf, removeWorktree,
} from '../../../app/testing/workflowStartHarness';
import { noAutomation } from '../../../app/testing/noAutomation';
import { FolderGuard } from '../../tasks/FolderGuard';
import { UNGUARDED_FOLDERS } from '../../tasks/testing/unguardedFolders';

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
    folders: new FolderGuard(harness.db, async () => true),
  });
}

function archiveService(): ThreadArchiveService {
  const closer = new TaskThreadRunCloser({
    taskRepo: taskRepo(),
    taskCleanupService: cleanupService(),
    executeTaskUseCase: { stopByTaskId: () => false, stopSettled: async () => null },
    windowRepo: new SqliteWindowRepository(harness.db),
    log: { warn: () => {} },
    stopStepRuns: (taskId: number) => execution.runner.stopTask(taskId),
  } as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]);
  return new ThreadArchiveService(threads, closer, harness.sessions.putAway, new ThreadGate(threads, new KeyedMutex()));
}
const archive = (threadId: number) => archiveService().archive(threadId, OPERATOR_PRINCIPAL, { endConversations: true });

async function deleteTask(taskId: number, query = '', stopByTaskId: () => boolean = () => false): Promise<{ statusCode: number; code?: string; worktree?: unknown }> {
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
    folders: new FolderGuard(harness.db, async () => true),
    executeTaskUseCase: { stopByTaskId, stopSettled: async () => null },
    threadGate: gate,
    threadConversations: new ThreadConversations(harness.db),
    deleteThread: noAutomation,
    stopStepRuns: (id: number) => execution.runner.stopAndLetGo(id),
  } as unknown as TasksRouteOptions);
  const answer = await app.inject({ method: 'DELETE', url: `/api/tasks/${taskId}${query}` });
  await app.close();
  const { code, worktree } = answer.json();
  return { statusCode: answer.statusCode, code, worktree };
}

/** The hub's Unit execution, as far as it goes before anything of a Unit is needed. */
const unitExecution = (): ExecuteTaskUseCase => Object.assign(Object.create(ExecuteTaskUseCase.prototype) as object, {
  threadGate: gate,
  startingExecutions: new Map(),
  unclosedWindows: new Map(),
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
    expect(kept).toEqual([{ threadId, path: worktree, reason: 'it holds changes that are not committed', code: 'uncommitted_changes', detail: null }]);
    await archiveService().unarchive(threadId);
    git(fixture.project, 'config', '--unset', 'status.showUntrackedFiles');
    const preview = await starter.preview(threadId, asked({ workspace: 'continue' }));
    expect(preview.problems).toEqual([]);
    expect(preview.target.continues).toEqual({ path: worktree, branch, uncommittedFiles: 1, hasPullRequest: false });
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

    expect(await archive(threadId)).toEqual([{ threadId, path: worktree, reason: 'it is not on a branch', code: 'not_on_branch', detail: null }]);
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

    expect(await deleteTask(threadId)).toEqual({
      statusCode: 409, code: 'worktree_has_changes',
      worktree: { path: worktree, reason: 'it holds changes that are not committed', code: 'uncommitted_changes', detail: null },
    });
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
    await removeWorktree(threadId, worktree);

    const unit = runs.start(threadId, { unitId: null, serverName: 'local' });

    const task = taskRepo().findByRun(unit)!;
    expect([task.worktreePath, task.worktreeBranch]).toEqual([null, null]);
    const slug = branch.slice(branch.indexOf(`-${threadId}-`) + `-${threadId}-`.length);
    const worktrees = new RemoteWorktreeService(harness.transportFactory.getTransport(harness.serverRepo.findByName('local')!));
    await expect(worktrees.create(fixture.project, threadId, slug, 'main', undefined, { path: task.worktreePath, branch: task.worktreeBranch },
      unitWorktreeRules(taskRepo().stepsHold(threadId)))).rejects.toThrow('holds commits');
    expect(git(fixture.project, 'log', '-1', '--format=%s', branch).trim()).toBe('work of the run');
  });

  it('uses a kept branch with no commit of its own as it is', async () => {
    const { threadId, worktree, branch } = await stopped();
    await removeWorktree(threadId, worktree);
    const slug = branch.slice(branch.indexOf(`-${threadId}-`) + `-${threadId}-`.length);
    const worktrees = new RemoteWorktreeService(harness.transportFactory.getTransport(harness.serverRepo.findByName('local')!));

    const made = await worktrees.create(fixture.project, threadId, slug, 'main', undefined, { path: null, branch: null },
      unitWorktreeRules(taskRepo().stepsHold(threadId)));
    expect(made.branch).toBe(branch);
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
      folders: UNGUARDED_FOLDERS,
      taskRepo: taskRepo(), serverRepo: harness.serverRepo, transportFactory: harness.transportFactory, projectServerRepo: { find: () => undefined, findByProject: () => [] },
      threadGate: new ThreadGate(threads, new KeyedMutex()),
      startingExecutions: new Map(),
      unclosedWindows: new Map(),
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

/** A `.gitignore` of the project's own, committed before any run. */
function ignoring(...patterns: string[]): void {
  fs.writeFileSync(path.join(fixture.project, '.gitignore'), patterns.join('\n'));
  fs.writeFileSync(path.join(fixture.project, 'tracked.txt'), 'as committed');
  git(fixture.project, 'add', '.gitignore', 'tracked.txt');
  git(fixture.project, 'commit', '-m', 'ignore');
}

describe('ignored and unseen files', { timeout: 180_000 }, () => {
  it('keeps a worktree with an ignored file of its own', async () => {
    ignoring('.env', 'node_modules/');
    const { threadId, worktree } = await stopped();
    fs.writeFileSync(path.join(worktree, '.env'), 'KEY=1');
    fs.mkdirSync(path.join(worktree, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(worktree, 'node_modules', 'x', 'index.js'), '');

    const kept = await archive(threadId);

    expect(fs.readFileSync(path.join(worktree, '.env'), 'utf8')).toBe('KEY=1');
    expect(kept).toEqual([{ threadId, path: worktree, reason: 'it holds ignored files that would be lost (.env)', code: 'ignored_files', detail: '.env' }]);
    expect((await deleteTask(threadId)).code).toBe('worktree_has_changes');
  });

  it('removes one whose ignored things are whole folders', async () => {
    ignoring('node_modules/', 'dist/');
    const { threadId, worktree } = await stopped();
    for (const folder of ['node_modules', 'dist']) {
      fs.mkdirSync(path.join(worktree, folder));
      fs.writeFileSync(path.join(worktree, folder, 'made.js'), '');
    }

    expect(await archive(threadId)).toEqual([]);
    expect(fs.existsSync(worktree)).toBe(false);
  });

  it.each(['--assume-unchanged', '--skip-worktree'])('keeps one with a change git was told not to look at (%s)', async (mark) => {
    ignoring('dist/');
    const { threadId, worktree } = await stopped();
    git(worktree, 'update-index', mark, 'tracked.txt');
    fs.writeFileSync(path.join(worktree, 'tracked.txt'), 'changed unseen');

    await archive(threadId);

    expect(fs.readFileSync(path.join(worktree, 'tracked.txt'), 'utf8')).toBe('changed unseen');
  });
});

const closing = () => closeProjectForDeletion({ gate, runner: execution.runner, tasks: taskRepo(), threads, executions: { stopByTaskId: () => false, stopSettled: async () => null }, ...NOTHING_TO_CLEAR });

describe('a project being deleted', { timeout: 180_000 }, () => {
  it('takes no start of any kind until the deletion is over', async () => {
    const threadId = newThread();
    const preview = await starter.preview(threadId, asked());
    let letGo!: () => void;
    const stopping = new Promise<string[]>((resolve) => { letGo = () => resolve([]); });
    vi.spyOn(execution.runner, 'stopProject').mockReturnValue(stopping);
    const projectRepo = new SqliteProjectRepository(harness.db, new SqliteWindowRepository(harness.db));
    const remove = vi.spyOn(projectRepo, 'delete').mockImplementation(() => undefined);
    const app = Fastify();
    await app.register(projectsRoutes, { projectRepo, closeProject: closing() } as unknown as ProjectsRouteOptions);

    const deleting = app.inject({ method: 'DELETE', url: '/api/projects/1' });
    await until(() => vi.mocked(execution.runner.stopProject).mock.calls.length === 1, 'the stop of the project\'s runs');

    const refused = { code: 'project_closing' };
    await expect(starter.start(threadId, { ...asked(), fingerprint: preview.fingerprint!, requestId: randomUUID() })).rejects.toMatchObject(refused);
    await expect(unitExecution().execute(1, threadId)).rejects.toMatchObject(refused);
    const conversations = conversationsOfOpenProjects(gate, new ThreadConversations(harness.db));
    expect(() => conversations.add({ threadId, projectId: 1, forStep: false, newThread: undefined }, () => ({ id: 1 }))).toThrow('is being deleted');
    expect(remove).not.toHaveBeenCalled();

    letGo();
    expect((await deleting).statusCode).toBe(200);
    expect(remove).toHaveBeenCalledWith(1);
    // Opened again, as after a deletion that was refused.
    await expect(gate.withActive(threadId, () => 'started')).resolves.toBe('started');
    await app.close();
  });
});

describe('deleting a task whose thread is locked by a start', () => {
  const held = async (threadId: number): Promise<() => void> => {
    let release!: () => void;
    await new Promise<void>((taken) => {
      void gate.withThreadLock(threadId, () => new Promise<void>((resolve) => { release = resolve; taken(); }));
    });
    return release;
  };

  it('does not wait for it when the task has no workflow run: it answers as it did', async () => {
    const taskId = newThread();
    const letGo = await held(taskId);
    const stop = vi.fn(() => false);

    const answer = await Promise.race([deleteTask(taskId, '', stop), new Promise((resolve) => setTimeout(() => resolve('waited'), 3000))]);
    letGo();

    expect(answer).toMatchObject({ statusCode: 200 });
    expect(stop).toHaveBeenCalled();
    expect(threadOf(taskId)).toBeNull();
  });

  it('stops the Unit execution before it waits, when the task has one', { timeout: 120_000 }, async () => {
    const { threadId } = await stopped();
    const letGo = await held(threadId);
    const stop = vi.fn(() => false);

    const deleting = deleteTask(threadId, '', stop);
    await until(() => stop.mock.calls.length === 1, 'the execution to be stopped');
    letGo();

    expect((await deleting).statusCode).toBe(200);
  });
});

describe('a thread archived with nothing changed, then run again', { timeout: 180_000 }, () => {
  async function archivedAndRestored(work?: (worktree: string) => void) {
    const left = await stopped();
    work?.(left.worktree);
    await archive(left.threadId);
    await archiveService().unarchive(left.threadId);
    return left;
  }

  it('goes on on the branch that was left, which holds no commit', async () => {
    const { threadId, branch } = await archivedAndRestored();

    const run = await begin(threadId);
    await handedOver(run.id, 'plan');

    expect(branchOf(worktreeOf(run.id))).toBe(branch);
  });

  it('says before the start that the branch of before holds work, and takes another name', async () => {
    const { threadId, branch } = await archivedAndRestored((worktree) => { git(worktree, 'commit', '--allow-empty', '-m', 'work'); });

    const preview = await starter.preview(threadId, asked());

    expect(preview.problems).toEqual([expect.objectContaining({ code: 'branch_exists', message: expect.stringContaining('another work branch name') })]);
    expect(codes(await starter.preview(threadId, asked({ workBranch: 'another' })))).toEqual([]);
    expect(branchExists(branch)).toBe(true);
  });
});

describe('a server whose registration is removed', { timeout: 180_000 }, () => {
  it('lets the task be deleted only by a person who was told its worktree cannot be checked', async () => {
    const { threadId, worktree } = await stopped();
    const forget = harness.serverRepo.findByName.bind(harness.serverRepo);
    vi.spyOn(harness.serverRepo, 'findByName').mockImplementation((name) => (name === 'local' ? null : forget(name)));

    expect(await deleteTask(threadId)).toMatchObject({
      statusCode: 409, code: 'worktree_unverifiable', worktree: { path: worktree, code: 'server_missing', detail: 'local' },
    });
    expect((await deleteTask(threadId, '?forgetWorktree=true')).statusCode).toBe(200);
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('does not let the flag remove the task over a worktree that can be checked and holds changes', async () => {
    const { threadId, worktree } = await stopped();
    fs.writeFileSync(path.join(worktree, 'new.txt'), 'x');

    expect((await deleteTask(threadId, '?forgetWorktree=true')).code).toBe('worktree_has_changes');
    expect(threadOf(threadId)).not.toBeNull();
  });

  it('is refused while a workflow run works there, with its conversations left as they are', async () => {
    const { threadId, run } = await working();
    const release = vi.fn(async () => []);
    const remove = vi.spyOn(harness.serverRepo, 'delete').mockImplementation(() => undefined);
    const app = Fastify();
    await app.register(serversRoutes, {
      serverRepo: harness.serverRepo, serverIsolationMutex: new KeyedMutex(), transportFactory: harness.transportFactory,
      agentHostRecorder: { forget: () => {} }, conversations: { release },
      hasStepRunsAtWork: (name: string) => execution.runner.atWorkOn(name),
    } as unknown as ServersRouteOptions);

    const refused = await app.inject({ method: 'DELETE', url: '/api/servers/local' });
    expect(refused.json()).toMatchObject({ code: 'steps_still_running' });
    expect(release).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    await starter.stop(threadId, run.id);
    expect((await app.inject({ method: 'DELETE', url: '/api/servers/local' })).statusCode).toBe(200);
    await app.close();
  });
});

describe('the base branch moved on while a thread was archived', { timeout: 180_000 }, () => {
  it('starts from where the base is now, on the branch that was left with no commit', async () => {
    const { threadId, branch } = await stopped();
    await archive(threadId);
    fs.writeFileSync(path.join(fixture.project, 'newer.txt'), 'newer');
    git(fixture.project, 'add', 'newer.txt');
    git(fixture.project, 'commit', '-m', 'newer');
    await archiveService().unarchive(threadId);

    const run = await begin(threadId);
    await handedOver(run.id, 'plan');

    expect(branchOf(worktreeOf(run.id))).toBe(branch);
    expect(fs.existsSync(path.join(worktreeOf(run.id), 'newer.txt'))).toBe(true);
  });
});

describe('work of its own inside an ignored folder', { timeout: 180_000 }, () => {
  it.each([
    ['another worktree', 'deep/er/in', (worktree: string, inside: string) => { git(worktree, 'worktree', 'add', '-b', 'inner', inside); }],
    ['another repository', 'deep/in', (_worktree: string, inside: string) => { git(fixture.root, 'init', inside); }],
  ])('keeps a worktree with %s in it', async (_what, where, make) => {
    ignoring('deep/');
    const { threadId, worktree } = await stopped();
    const inside = path.join(worktree, ...where.split('/'));
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    make(worktree, inside);
    fs.writeFileSync(path.join(inside, 'unsaved.txt'), 'unsaved');

    const kept = await archive(threadId);

    expect(fs.readFileSync(path.join(inside, 'unsaved.txt'), 'utf8')).toBe('unsaved');
    expect(kept).toEqual([expect.objectContaining({ threadId, path: worktree })]);
  });
});

describe('a hub that went away before it wrote down that the worktree was made', { timeout: 180_000 }, () => {
  /** The place and the planned branch are on the run; the branch is written only once the worktree is there. */
  const unwritten = (runId: number) => harness.db.prepare('UPDATE runs SET worktree_branch = NULL WHERE id = ?').run(runId);

  it('removes the worktree git says is the planned one', async () => {
    const { threadId, run, worktree, branch } = await stopped();
    unwritten(run.id);

    expect(await archive(threadId)).toEqual([]);
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists(branch)).toBe(true);
  });

  it.each([
    ['holds changes', (worktree: string) => fs.writeFileSync(path.join(worktree, 'new.txt'), 'x'), 'not committed'],
    ['is on another branch', (worktree: string) => { git(worktree, 'checkout', '-b', 'other'); }, 'something other than'],
  ])('keeps a worktree that %s', async (_what, change, reason) => {
    const { threadId, run, worktree } = await stopped();
    unwritten(run.id);
    change(worktree);

    expect(await archive(threadId)).toEqual([expect.objectContaining({ path: worktree, reason: expect.stringContaining(reason) })]);
    expect(fs.existsSync(worktree)).toBe(true);
  });
});

describe('deleting a task whose conversation is idle in its worktree', { timeout: 180_000 }, () => {
  it('is not taken to be at work once its process was ended', async () => {
    const { threadId } = await stopped();

    await execution.runner.stopAndLetGo(threadId);

    // Without waiting for the hub's next look at a conversation whose connection went away.
    expect(execution.runner.unstopped(threadId)).toEqual([]);
  });

  it('ends the conversation\'s process before the folder is removed', async () => {
    const { threadId, row } = await stopped();
    // A stop ends the process; something said in the conversation since leaves one at rest, with the worktree as its folder.
    const id = randomUUID();
    await harness.sessions.service.send(row.sessionId!, { id, text: 'hello', kind: 'typed' });
    await until(() => harness.sessions.service.progress(row.sessionId!, id).turn?.state === 'completed', 'the answer');
    expect(liveClaudes(fixture)).toHaveLength(1);

    expect((await deleteTask(threadId)).statusCode).toBe(200);
    await until(() => liveClaudes(fixture).length === 0, 'the conversation\'s process to end');
  });
});

describe('a check of the worktree that was cut off', { timeout: 180_000 }, () => {
  it('does not take a worktree left under the name of the check for gone', async () => {
    const { threadId, worktree } = await stopped();
    fs.writeFileSync(path.join(worktree, 'new.txt'), 'mine');
    await execution.runner.stopAndLetGo(threadId);
    await until(() => { try { fs.renameSync(worktree, `${worktree}.in-use-check`); return true; } catch { return false; } }, 'the folder to be free');

    expect((await deleteTask(threadId)).code).toBe('worktree_has_changes');
    expect(fs.readFileSync(path.join(worktree, 'new.txt'), 'utf8')).toBe('mine');
  });
});

describe('a task whose worktree another project works in', { timeout: 180_000 }, () => {
  it('is refused before anything of it is stopped', async () => {
    const { threadId, run, worktree } = await working();
    harness.db.prepare("INSERT INTO projects (id, name, slug) VALUES (2, 'B', 'b')").run();
    harness.db.prepare("INSERT INTO project_servers (project_id, server_name, working_directory, tmux_session) VALUES (2, 'local', ?, 'b')").run(worktree);

    expect(await deleteTask(threadId)).toMatchObject({ statusCode: 409, worktree: { code: 'in_use_elsewhere' } });

    expect(rowOf(run.id, 'plan')!.state).toBe('running');
    release('plan');
  });

  it('is not deleted: the worktree is kept, and who uses it is said', async () => {
    const { threadId, worktree } = await stopped();
    harness.db.prepare("INSERT INTO projects (id, name, slug) VALUES (2, 'B', 'b')").run();
    harness.db.prepare("INSERT INTO project_servers (project_id, server_name, working_directory, tmux_session) VALUES (2, 'local', ?, 'b')").run(worktree);

    const answer = await deleteTask(threadId);

    expect(answer).toMatchObject({ statusCode: 409, worktree: { code: 'in_use_elsewhere', detail: 'B' } });
    expect(fs.existsSync(worktree)).toBe(true);
  });
});
