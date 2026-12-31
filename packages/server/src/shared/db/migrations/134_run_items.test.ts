import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

function before134(): InstanceType<typeof Database> {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {}, 134);
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'p');
    INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'parent'), (2, 1, 'child');
    INSERT INTO runs (id, task_id, number) VALUES (1, 1, 1), (2, 2, 1);
    INSERT INTO run_steps (id, run_id, step_id, attempt, lane, state) VALUES (1, 1, 'items', 1, 0, 'running'), (2, 1, 'items', 2, 0, 'running');
  `);
  return db;
}

function contents(db: InstanceType<typeof Database>): Record<string, unknown[]> {
  return Object.fromEntries(['projects', 'tasks', 'runs', 'run_steps'].map((name) => [name, db.prepare(`SELECT * FROM ${name}`).all()]));
}

const migrated = (): InstanceType<typeof Database> => {
  const db = before134();
  applyMigrations(db, {}, 135);
  return db;
};

const insertItem = (db: InstanceType<typeof Database>, runStepId: number, state = 'waiting'): number => Number(db.prepare(
  "INSERT INTO run_items (run_step_id, seq, thread_id, after_json, fingerprint, state) VALUES (?, 0, 2, '[]', 'x', ?)",
).run(runStepId, state).lastInsertRowid);

const insertAttempt = (db: InstanceType<typeof Database>, item: number, number: number, request: string): void => {
  db.prepare('INSERT INTO run_item_attempts (item_id, number, kind, start_request_id, child_run_id) VALUES (?, ?, ?, ?, 2)')
    .run(item, number, 'work', request);
};

describe('migration 134: run_items', () => {
  it('leaves what the existing tables hold unchanged', () => {
    const db = before134();
    const before = contents(db);
    applyMigrations(db, {}, 135);
    expect(contents(db)).toEqual(before);
  });

  it('lets a sub-thread be in one unended item, whatever its state', () => {
    const db = migrated();
    const first = insertItem(db, 1, 'confirm');
    expect(() => insertItem(db, 2)).toThrow(/UNIQUE/);
    db.prepare("UPDATE run_items SET ended_at = datetime('now') WHERE id = ?").run(first);
    expect(() => insertItem(db, 2)).not.toThrow();
  });

  it('refuses an unknown state, a repeated attempt and a repeated start request', () => {
    const db = migrated();
    expect(() => insertItem(db, 1, 'bogus')).toThrow(/CHECK/);
    const item = insertItem(db, 1);
    insertAttempt(db, item, 1, 'r1');
    expect(() => insertAttempt(db, item, 1, 'r2')).toThrow(/UNIQUE/);
    expect(() => insertAttempt(db, item, 2, 'r1')).toThrow(/UNIQUE/);
  });

  it('keeps an attempt whose run is removed, and removes the rows with the parent\'s step', () => {
    const db = migrated();
    insertAttempt(db, insertItem(db, 1), 1, 'r1');
    db.prepare('DELETE FROM runs WHERE id = 2').run();
    expect(db.prepare('SELECT child_run_id FROM run_item_attempts').get()).toEqual({ child_run_id: null });
    db.prepare('DELETE FROM run_steps WHERE id = 1').run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM run_item_attempts').get()).toEqual({ n: 0 });
  });
});
