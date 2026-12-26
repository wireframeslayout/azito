import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../shared/db/Database';
import { seedHardCases, type HardCases } from '../../shared/db/testing/hardCaseFixtures';
import runsRoutes from '../runs/routes';
import { SqliteRunRepository } from '../runs/SqliteRunRepository';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import tasksRoutes, { type TasksRouteOptions } from './routes';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import type { Task } from './Task';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';

// What the API answers about a task is the same before and after its execution state moved to a run.

// The hard cases hold values no writer produces (on purpose): only the sameness is looked at here, not the contract.
vi.unmock('../../shared/http/registerRoute');

let db: Database.Database;
let cases: HardCases;

beforeEach(() => {
  db = new Database(':memory:');
  cases = seedHardCases(db);
  applyMigrations(db, {});
});

afterEach(() => db.close());

/** Reads tasks the way the previous generation did, from the columns the migration left as they were. */
function previousReader(repo: SqliteTaskRepository): TasksRouteOptions['taskRepo'] {
  const { toEntity } = repo as unknown as { toEntity(row: unknown): Task };
  const read = (where: string, ...params: unknown[]): Task[] =>
    db.prepare(`SELECT * FROM tasks ${where} ORDER BY priority DESC, created_at DESC`).all(...params).map((row) => toEntity.call(repo, row));
  return {
    findAll: () => read(''),
    findByProject: (projectId: number) => read('WHERE project_id = ?', projectId),
    findByStatus: (status: string) => read('WHERE status = ?', status),
    findById: (id: number) => read('WHERE id = ?', id)[0] ?? null,
  } as unknown as TasksRouteOptions['taskRepo'];
}

async function appWith(taskRepo: TasksRouteOptions['taskRepo']) {
  const app = Fastify();
  await app.register(tasksRoutes, {
    taskRepo,
    windowRepo: new SqliteWindowRepository(db),
    projectRepo: { findById: () => null },
    projectServerRepo: { find: () => null, findByProject: () => [] },
    serverRepo: { findByName: () => null },
    unitRepo: { findById: () => null },
  } as unknown as TasksRouteOptions);
  return app;
}

describe('task responses across the move to runs', () => {
  it('are the same, for the list, its filters and every task', async () => {
    const repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
    const before = await appWith(previousReader(repo));
    const after = await appWith(repo);
    const ids = (db.prepare('SELECT id FROM tasks ORDER BY id').all() as Array<{ id: number }>).map((r) => r.id);
    const urls = ['/api/tasks', '/api/tasks?project_id=1', '/api/tasks?status=review', '/api/tasks?status=open', ...ids.map((id) => `/api/tasks/${id}`), '/api/tasks/999999'];

    for (const url of urls) {
      const [was, is] = await Promise.all([before.inject({ url }), after.inject({ url })]);
      expect({ url, status: is.statusCode, body: is.json() }).toEqual({ url, status: was.statusCode, body: was.json() });
    }
  });

  it("lists a task's runs that have begun, and nothing for one that only waits", async () => {
    const app = Fastify();
    const repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
    await app.register(runsRoutes, { runRepo: new SqliteRunRepository(db), taskExists: (id) => repo.findById(id) !== null });
    const get = async (id: number) => app.inject({ url: `/api/tasks/${id}/runs` });

    const first = (await get(cases.byStatus.review)).json();
    expect(first).toEqual([expect.objectContaining({ taskId: cases.byStatus.review, number: 1, status: 'review', migrated: true, endReason: null, prUrl: 'secret-pr' })]);
    expect((await get(cases.preApproved)).json()).toEqual([]);
    expect((await get(cases.untouched)).json()).toEqual([]);
    expect((await get(999999)).statusCode).toBe(404);

    repo.updateStatus(repo.startRun(cases.byStatus.review, { unitId: null, serverName: 'local' }), 'running');
    repo.startRun(cases.byStatus.review, { unitId: null, serverName: 'local' });
    const all = (await get(cases.byStatus.review)).json() as Array<{ number: number; status: string; endReason: string | null }>;
    expect(all.map((r) => [r.number, r.status, r.endReason])).toEqual([[1, 'review', null], [2, 'failed', 'superseded'], [3, 'running', null]]);
  });
});
