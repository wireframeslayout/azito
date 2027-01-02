import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ThreadConversations } from '../threads/ThreadConversations';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';
import tasksRoutes, { type TasksRouteOptions } from './routes';
import { TaskCleanupService, type TaskCleanupDeps } from './TaskCleanupService';
import { noAutomation } from '../../app/testing/noAutomation';

let db: SqliteDatabase;
let repo: SqliteTaskRepository;
let ids: {
  visibleTask: number;
  visibleChild: number;
  visibleRun: number;
  visibleWindow: number;
  hiddenTask: number;
  hiddenRun: number;
  hiddenWindow: number;
};

function insertRow(table: string, row: Record<string, unknown>): number {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  return Number(db.prepare(sql).run(...Object.values(row)).lastInsertRowid);
}

beforeEach(() => {
  db = openDatabase(':memory:');
  repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (1, 'u')").run();
  const visibleTask = insertRow('tasks', {
    project_id: 1, unit_id: 1, server_name: 'local', title: 'visible',
  });
  const visibleRun = insertRow('runs', { task_id: visibleTask, number: 1, status: 'running', agent_session_id: 'sess-visible' });
  const visibleWindow = insertRow('windows', {
    owner_type: 'task', task_id: visibleTask, server_name: 'local', tmux_target: 'ws:visible', is_primary: 1, run_id: visibleRun,
  });
  const visibleChild = insertRow('tasks', {
    project_id: 1, title: 'visible child', created_by_kind: 'task', created_by_id: 99, created_via_generation: 1,
  });
  const hiddenTask = insertRow('tasks', {
    project_id: null, unit_id: 1, server_name: 'local', title: 'hidden thread', created_by_kind: 'task', created_by_id: 99, created_via_generation: 1,
  });
  const hiddenRun = insertRow('runs', { task_id: hiddenTask, number: 1, status: 'running', agent_session_id: 'sess-hidden' });
  const hiddenWindow = insertRow('windows', {
    owner_type: 'task', task_id: hiddenTask, server_name: 'local', tmux_target: 'ws:hidden', is_primary: 1, run_id: hiddenRun,
  });
  ids = { visibleTask, visibleChild, visibleRun, visibleWindow, hiddenTask, hiddenRun, hiddenWindow };
});

afterEach(() => db.close());

describe('SqliteTaskRepository reads never show a project-less thread', () => {
  it('omits the thread from every lookup', () => {
    expect(repo.findAll().map((t) => t.id)).toEqual(expect.arrayContaining([ids.visibleTask, ids.visibleChild]));
    expect(repo.findAll().map((t) => t.id)).not.toContain(ids.hiddenTask);
    expect(repo.findByProject(1).map((t) => t.id)).toEqual(expect.arrayContaining([ids.visibleTask, ids.visibleChild]));
    expect(repo.findByProject(1).map((t) => t.id)).not.toContain(ids.hiddenTask);
    expect(repo.findByUnit(1).map((t) => t.id)).toEqual([ids.visibleTask]);
    expect(repo.findByStatus('running').map((t) => t.id)).toEqual([ids.visibleTask]);
    expect(repo.findById(ids.visibleTask)?.title).toBe('visible');
    expect(repo.findById(ids.hiddenTask)).toBeNull();
    expect(repo.findByRun({ taskId: ids.visibleTask, runId: ids.visibleRun })?.id).toBe(ids.visibleTask);
    expect(repo.findByRun({ taskId: ids.hiddenTask, runId: ids.hiddenRun })).toBeNull();
    expect(repo.findForWindow(ids.visibleWindow)?.id).toBe(ids.visibleTask);
    expect(repo.findForWindow(ids.hiddenWindow)).toBeNull();
    expect(repo.findAgentSessionIdsByServer('local')).toEqual(new Set(['sess-visible']));
    expect(repo.countChildren(99)).toBe(1);
    expect(repo.countChildrenInGeneration(99, 1)).toBe(1);
  });

  it('answers 404 for the thread and leaves it out of the task list over HTTP', async () => {
    const app = Fastify();
    const opts = {
      taskRepo: repo,
      windowRepo: { findByTask: () => [], findByTaskIds: () => new Map() },
      projectRepo: { findById: () => null },
      unitRepo: { findById: () => null },
      projectServerRepo: { findByProjects: () => new Map() },
    } as unknown as TasksRouteOptions;
    await app.register(tasksRoutes, opts);

    const detail = await app.inject({ method: 'GET', url: `/api/tasks/${ids.hiddenTask}` });
    expect(detail.statusCode).toBe(404);
    const visible = await app.inject({ method: 'GET', url: `/api/tasks/${ids.visibleTask}` });
    expect(visible.statusCode).toBe(200);

    const list = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(list.statusCode).toBe(200);
    const listed = (list.json() as Array<{ id: number }>).map((t) => t.id);
    expect(listed).toContain(ids.visibleTask);
    expect(listed).not.toContain(ids.hiddenTask);
    await app.close();
  });
});

describe('threads in the task lists', () => {
  const listed = (): number[][] => [repo.findAll(), repo.findByProject(1), repo.findByUnit(1), repo.findByStatus('open')]
    .map((tasks) => tasks.map((t) => t.id));

  it.each(['chat', 'thread'])('leaves a row of origin %s out of all four until it has a run', (origin) => {
    const id = insertRow('tasks', { project_id: 1, unit_id: 1, title: 'made for a chat', thread_origin: origin });
    for (const ids of listed()) expect(ids).not.toContain(id);
    expect(repo.findById(id)?.title).toBe('made for a chat');

    repo.currentRun(id);

    for (const ids of listed()) expect(ids).toContain(id);
  });

  it('keeps a thread archived without ever running out of the lists', () => {
    const id = insertRow('tasks', { project_id: 1, title: 'chat', thread_origin: 'chat' });
    new SqliteThreadRepository(db).markArchived(id, false);
    expect(repo.findAll().map((t) => t.id)).not.toContain(id);
  });

  it('stops following the main conversation only when the title is changed', () => {
    const id = insertRow('tasks', { project_id: 1, title: 'chat', thread_origin: 'chat', title_from_main: 1 });
    const following = (): unknown => db.prepare('SELECT title_from_main FROM tasks WHERE id = ?').pluck().get(id);

    repo.update(id, { title: 'chat', priority: 1 });
    repo.update(id, { priority: 2 });
    expect(following()).toBe(1);

    repo.update(id, { title: 'mine' });
    expect(following()).toBe(0);
    expect(repo.findById(id)?.title).toBe('mine');
  });

  it('gives the conversations of a deleted task threads of their own', async () => {
    const session = insertRow('sessions', {
      task_id: ids.visibleChild, project_id: 1, server_name: 'local', harness: 'claude', harness_session_id: 'h', cwd: '/w', permission_mode: 'default',
    });
    const app = Fastify();
    await app.register(tasksRoutes, {
      taskRepo: repo,
      windowRepo: { findByTask: () => [] },
      projectRepo: { findById: () => null },
      projectServerRepo: { findByProject: () => [] },
      logRepo: { findByTask: () => [] },
      executeTaskUseCase: { stopByTaskId: () => false, stopSettled: async () => null },
      taskCleanupService: new TaskCleanupService({
        taskRepo: repo, projectServerRepo: { findByProject: () => [] }, logRepo: { findByTask: () => [] },
      } as unknown as TaskCleanupDeps),
      stopStepRuns: async () => [],
      threadGate: { withThreadLock: async (_id: number, work: () => unknown) => work() },
      threadConversations: new ThreadConversations(db),
      deleteThread: noAutomation,
    } as unknown as TasksRouteOptions);

    const res = await app.inject({ method: 'DELETE', url: `/api/tasks/${ids.visibleChild}` });

    expect(res.statusCode).toBe(200);
    const thread = db.prepare('SELECT task_id FROM sessions WHERE id = ?').pluck().get(session) as number;
    expect(new SqliteThreadRepository(db).find(thread)).toMatchObject({ origin: 'chat', mainSessionId: session });
    await app.close();
  });
});
