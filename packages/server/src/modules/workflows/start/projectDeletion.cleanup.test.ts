/** Deleting a project that has runs and conversations: real runner processes, a fake `claude` and a real git repository. */
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { mapAppError } from '../../../app/mapAppError';
import { closeProjectForDeletion } from '../../../app/projectClosing';
import {
  begin, execution, fixture, flag, gate, handedOver, harness, newThread, release, report, rowOf, setUp, tearDown, threads, worktreeOf,
} from '../../../app/testing/workflowStartHarness';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import { RemoteWorktreeService } from '../../git/RemoteWorktreeService';
import projectsRoutes, { type ProjectsRouteOptions } from '../../projects/routes';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';
import { liveClaudes, newConversation, until } from '../../sessions/testing/sessionHarness';
import { remainingUnitPlaces } from '../../tasks/remainingUnitPlaces';
import { SqliteExecutionLogRepository } from '../../tasks/SqliteExecutionLogRepository';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { TaskCleanupService } from '../../tasks/TaskCleanupService';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { FolderGuard } from '../../tasks/FolderGuard';

beforeEach(setUp);
afterEach(tearDown);

/** A second project, and another path to a folder of the worktree as it might register it. */
function otherProjectIn(worktree: string): string {
  harness.db.prepare("INSERT INTO projects (id, name, slug) VALUES (2, 'B', 'b')").run();
  const link = path.join(fixture.root, 'link-to-worktree');
  fs.symlinkSync(worktree, link, 'junction');
  return link;
}

/** The conversation is the CLI's, in a window a `claude` runs in. */
function heldByClaude(sessionId: number): void {
  const windowId = new SqliteWindowRepository(harness.db).add({
    ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: 'azito:cli', label: 'cli', isPrimary: false,
    windowType: 'agent', workerType: null, workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: null, paneLayout: null, sleeping: false,
  });
  harness.db.prepare("UPDATE sessions SET owner = 'cli', window_id = ? WHERE id = ?").run(windowId, sessionId);
  const { deps } = harness.sessions.handoff as unknown as { deps: { terminal: { find(): Promise<unknown> } } };
  vi.spyOn(deps.terminal, 'find').mockResolvedValue({ windowId, claudes: [{ pid: 1, startMs: 1 }], others: [], otherClaude: false });
}

/** `windowGone`: whether the windows of the project being deleted are off their server. */
async function server({ windowGone = true } = {}) {
  const tasks = new SqliteTaskRepository(harness.db, new SqliteTaskTokenRepository(harness.db));
  const windowRepo = new SqliteWindowRepository(harness.db);
  const projectRepo = new SqliteProjectRepository(harness.db, windowRepo);
  const projectServerRepo = new SqliteProjectServerRepository(harness.db);
  const muxDriverRegistry = { resolve: () => { throw new Error('a workflow run has no window'); } } as never;
  const worktrees = new TaskCleanupService({
    taskRepo: tasks,
    serverRepo: harness.serverRepo,
    worktreeServiceFactory: { create: (transport) => new RemoteWorktreeService(transport) },
    transportFactory: harness.transportFactory,
    projectServerRepo,
    projectRepo,
    muxDriverRegistry,
    windowRepo,
    logRepo: new SqliteExecutionLogRepository(harness.db),
    taskTempFiles: new TaskTempFiles(path.join(fixture.root, 'temp'), process.platform === 'win32' ? 'win32' : 'linux'),
    folders: new FolderGuard(harness.db, async () => windowGone),
  });
  const closeProject = closeProjectForDeletion({
    gate, runner: execution.runner, tasks, threads, worktrees, conversations: harness.sessions.putAway,
    executions: { stopByTaskId: () => false, stopSettled: async () => null },
    unitPlaces: (taskId) => remainingUnitPlaces({
      taskRepo: tasks, serverRepo: harness.serverRepo, transportFactory: harness.transportFactory, muxDriverRegistry, windowRepo, projectServerRepo,
    }, taskId),
  });
  const app = Fastify();
  app.setErrorHandler((err, _request, reply) => {
    const mapped = mapAppError(err);
    return mapped ? reply.status(mapped.status).send(mapped.body) : reply.send(err);
  });
  await app.register(projectsRoutes, { projectRepo, closeProject } as unknown as ProjectsRouteOptions);
  return {
    projectRepo,
    delete: (payload?: { evenIfUnreachable: boolean }) => app.inject({ method: 'DELETE', url: '/api/projects/1', ...(payload ? { payload } : {}) }),
  };
}

/** A run that waits for a person to confirm its plan. */
async function waitingRun() {
  const threadId = newThread();
  const run = await begin(threadId);
  report(await handedOver(run.id, 'plan'));
  release('plan');
  await until(() => rowOf(run.id, 'plan')!.state === 'confirm', 'the plan to wait');
  return { run, worktree: worktreeOf(run.id) };
}

/** A chat of the project that has had `claude` say something, so that its process is there. */
async function chat(text: string): Promise<number> {
  const id = await newConversation(harness.sessions, fixture);
  await harness.sessions.service.send(id, { id: randomUUID(), text, kind: 'typed' });
  await until(() => harness.sessions.service.detail(id).turns.every((turn) => turn.state === 'completed'), 'the answer');
  return id;
}

describe('deleting a project with work in it', { timeout: 180_000 }, () => {
  it('leaves no process of its runs or chats, and removes a worktree that holds nothing', async () => {
    const { worktree } = await waitingRun();
    await chat('cron:600000');
    expect(liveClaudes(fixture).length).toBeGreaterThan(0);
    const { delete: deleteProject, projectRepo } = await server();

    const answer = await deleteProject();

    expect(answer.json()).toEqual({ ok: true });
    await until(() => liveClaudes(fixture).length === 0, 'every claude to end');
    expect(fs.existsSync(worktree)).toBe(false);
    expect(projectRepo.findById(1)).toBeNull();
  });

  it('removes five worktrees that hold nothing, cleared beside each other', async () => {
    const worktrees = [];
    for (let i = 0; i < 5; i += 1) {
      const threadId = newThread();
      const run = await begin(threadId);
      await handedOver(run.id, 'plan');
      worktrees.push(worktreeOf(run.id));
      await execution.runner.stop({ taskId: threadId, runId: run.id });
    }
    const { delete: deleteProject } = await server();

    const answer = await deleteProject();

    expect(answer.json()).toEqual({ ok: true });
    expect(worktrees.filter((worktree) => fs.existsSync(worktree))).toEqual([]);
  });

  it('keeps a worktree with changes and says where it is', async () => {
    const { worktree } = await waitingRun();
    fs.writeFileSync(path.join(worktree, 'new.txt'), 'untracked');
    const { delete: deleteProject } = await server();

    const answer = await deleteProject();

    expect(answer.json().leftBehind.worktrees).toMatchObject([{ path: worktree, code: 'uncommitted_changes' }]);
    expect(fs.existsSync(path.join(worktree, 'new.txt'))).toBe(true);
  });

  it('keeps a worktree a conversation of another project works in, through whichever path', async () => {
    const { worktree } = await waitingRun();
    const link = otherProjectIn(worktree);
    const other = await chat('hello');
    harness.db.prepare('UPDATE sessions SET project_id = 2, task_id = NULL, cwd = ? WHERE id = ?').run(link, other);
    const { delete: deleteProject } = await server();

    const answer = await deleteProject();

    expect(answer.json().leftBehind.worktrees).toMatchObject([{ path: worktree, code: 'in_use_elsewhere', detail: expect.stringMatching(/^B \/ W-\d+$/) }]);
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('keeps a worktree a window of its own is in, which stays on its server', async () => {
    const { worktree } = await waitingRun();
    new SqliteWindowRepository(harness.db).add({
      ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: 'azito:own', label: 'own', isPrimary: false,
      windowType: 'terminal', workerType: null, workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: worktree, paneLayout: null, sleeping: false,
    });
    const { delete: deleteProject } = await server({ windowGone: false });

    const answer = await deleteProject();

    expect(answer.json().leftBehind.worktrees).toMatchObject([{ path: worktree, code: 'in_use_elsewhere' }]);
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('keeps a worktree a window of another project is in', async () => {
    const { worktree } = await waitingRun();
    const link = otherProjectIn(worktree);
    new SqliteWindowRepository(harness.db).add({
      ownerType: 'project', projectId: 2, taskId: null, serverName: 'local', tmuxTarget: 'azito:b', label: 'b-window', isPrimary: false,
      windowType: 'terminal', workerType: null, workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: link, paneLayout: null, sleeping: false,
    });
    const { delete: deleteProject } = await server();

    const answer = await deleteProject();

    expect(answer.json().leftBehind.worktrees).toMatchObject([{ code: 'in_use_elsewhere', detail: 'B / b-window' }]);
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('deletes nothing while a conversation does not stop, stays open, and goes on when asked again', async () => {
    const id = await chat('hello');
    const halt = vi.spyOn(harness.sessions.service, 'halt').mockRejectedValueOnce(new Error('no answer'));
    const { delete: deleteProject, projectRepo } = await server();

    const refused = await deleteProject();

    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'conversations_still_running', conversations: [{ sessionId: id, reason: 'not_stopped' }] });
    expect(projectRepo.findById(1)).not.toBeNull();
    expect(() => gate.assertProjectOpen(1)).not.toThrow();
    halt.mockRestore();
    expect((await deleteProject()).statusCode).toBe(200);
    await until(() => liveClaudes(fixture).length === 0, 'every claude to end');
  });

  it('offers to delete past a server that cannot be reached, and says what was not stopped', async () => {
    const id = await chat('hello');
    const { deps } = harness.sessions.putAway as unknown as { deps: { host: { isRunning(sessionId: number): Promise<boolean> } } };
    vi.spyOn(deps.host, 'isRunning').mockRejectedValue(new AgentUnreachableError('far', 'timeout'));
    const { delete: deleteProject } = await server();

    const refused = await deleteProject();
    expect(refused.json()).toMatchObject({ code: 'conversations_unreachable', conversations: [{ sessionId: id, reason: 'unreachable' }] });

    const answer = await deleteProject({ evenIfUnreachable: true });
    expect(answer.json().leftBehind.conversations).toMatchObject([{ sessionId: id }]);
    vi.restoreAllMocks();
  });

  it('stops nothing when a claude in a terminal will refuse it, and names the conversation', async () => {
    const threadId = newThread();
    const run = await begin(threadId);
    await handedOver(run.id, 'plan');
    const busy = await newConversation(harness.sessions, fixture);
    await harness.sessions.service.send(busy, { id: randomUUID(), text: `hold:${flag('chat')}`, kind: 'typed' });
    const turn = () => harness.sessions.service.detail(busy).turns.at(-1)!.state;
    await until(() => turn() === 'running', 'the chat to be at work');
    const inTerminal = await chat('hello');
    heldByClaude(inTerminal);
    const { delete: deleteProject } = await server();

    const refused = await deleteProject();

    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'conversations_still_running', conversations: [{ sessionId: inTerminal, reason: 'in_terminal' }] });
    expect(turn()).toBe('running');
    expect(rowOf(run.id, 'plan')!.state).toBe('running');
    release('chat');
    release('plan');
  });

  it('takes no message while the project is being deleted', async () => {
    const id = await chat('hello');
    const reopen = await gate.closeProject(1, () => false);

    await expect(harness.sessions.service.send(id, { id: randomUUID(), text: 'more', kind: 'typed' })).rejects.toMatchObject({ code: 'project_closing' });
    reopen();
  });
});
