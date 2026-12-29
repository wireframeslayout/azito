import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

const opened: Database.Database[] = [];

afterEach(() => {
  while (opened.length > 0) opened.pop()!.close();
});

function track(db: Database.Database): Database.Database {
  opened.push(db);
  return db;
}

function beforeArchive(): Database.Database {
  const db = track(new Database(':memory:'));
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {}, 105);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  return db;
}

function addTask(db: Database.Database, id: number, updatedAt = '2025-01-02 03:04:05'): number {
  db.prepare("INSERT INTO tasks (id, project_id, title, updated_at) VALUES (?, 1, ?, ?)").run(id, `task-${id}`, updatedAt);
  return id;
}

function addRun(db: Database.Database, taskId: number, number: number, status: string, endReason: string | null = null): number {
  const made = db
    .prepare('INSERT INTO runs (task_id, number, status, end_reason) VALUES (?, ?, ?, ?)')
    .run(taskId, number, status, endReason);
  return Number(made.lastInsertRowid);
}

describe('migration 105: thread archive columns', () => {
  it('adds archived_at and archived_with_parent with defaults and keeps every existing column value', () => {
    const db = beforeArchive();
    addTask(db, 1, '2025-01-02 03:04:05');
    addTask(db, 2, '2025-01-03 03:04:05');
    addRun(db, 1, 1, 'running');
    const columnsBefore = (db.pragma('table_info(tasks)') as Array<{ name: string }>).map((c) => c.name);
    const rowsBefore = db.prepare(`SELECT ${columnsBefore.map((c) => `"${c}"`).join(', ')} FROM tasks ORDER BY id`).all();

    applyMigrations(db, {});

    const info = db.pragma('table_info(tasks)') as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>;
    expect(info.slice(0, columnsBefore.length).map((c) => c.name)).toEqual(columnsBefore);
    expect(info.slice(columnsBefore.length).map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, dflt_value: c.dflt_value }))).toEqual([
      { name: 'archived_at', type: 'TEXT', notnull: 0, dflt_value: null },
      { name: 'archived_with_parent', type: 'INTEGER', notnull: 1, dflt_value: '0' },
      // Migration 116.
      { name: 'thread_origin', type: 'TEXT', notnull: 0, dflt_value: null },
      { name: 'title_from_main', type: 'INTEGER', notnull: 1, dflt_value: '0' },
    ]);
    expect(db.prepare(`SELECT ${columnsBefore.map((c) => `"${c}"`).join(', ')} FROM tasks ORDER BY id`).all()).toEqual(rowsBefore);
    expect(db.prepare('SELECT id, archived_at, archived_with_parent FROM tasks ORDER BY id').all()).toEqual([
      { id: 1, archived_at: null, archived_with_parent: 0 },
      { id: 2, archived_at: null, archived_with_parent: 0 },
    ]);
  });

  it('fills archived_at from updated_at only for tasks whose latest non-withdrawn run is archived', () => {
    const db = beforeArchive();
    addTask(db, 1, '2025-01-10 00:00:00');
    addRun(db, 1, 1, 'archived');

    addTask(db, 2, '2025-01-11 00:00:00');
    addRun(db, 2, 1, 'archived');
    addRun(db, 2, 2, 'open');

    addTask(db, 3, '2025-01-12 00:00:00');
    addRun(db, 3, 1, 'open');
    addRun(db, 3, 2, 'archived');

    addTask(db, 4, '2025-01-13 00:00:00');
    addRun(db, 4, 1, 'open');

    addTask(db, 5, '2025-01-14 00:00:00');
    addRun(db, 5, 1, 'open');
    addRun(db, 5, 2, 'archived', 'withdrawn');

    applyMigrations(db, {});

    expect(db.prepare('SELECT id, archived_at, archived_with_parent FROM tasks ORDER BY id').all()).toEqual([
      { id: 1, archived_at: '2025-01-10 00:00:00', archived_with_parent: 0 },
      { id: 2, archived_at: null, archived_with_parent: 0 },
      { id: 3, archived_at: '2025-01-12 00:00:00', archived_with_parent: 0 },
      { id: 4, archived_at: null, archived_with_parent: 0 },
      { id: 5, archived_at: null, archived_with_parent: 0 },
    ]);
  });
});
