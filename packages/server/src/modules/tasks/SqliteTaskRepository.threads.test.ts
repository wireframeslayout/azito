import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';
import tasksRoutes, { type TasksRouteOptions } from './routes';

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
