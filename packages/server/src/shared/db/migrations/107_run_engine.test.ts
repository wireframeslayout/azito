import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function through106(): Database.Database {
  const opened = new Database(':memory:');
  opened.pragma('foreign_keys = ON');
  applyMigrations(opened, {}, 107);
  opened.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  opened.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
  db = opened;
  return opened;
}

function addRun(database: Database.Database, number: number, status = 'open'): number {
  return Number(database.prepare('INSERT INTO runs (task_id, number, status) VALUES (1, ?, ?)').run(number, status).lastInsertRowid);
}

describe('migration 107: a run says which execution system carries it out', () => {
  it('makes every run that already exists legacy, without changing what it holds', () => {
    const database = through106();
    const first = addRun(database, 1, 'review');
    const second = addRun(database, 2, 'failed');
    database.prepare("UPDATE runs SET current_phase = 'planning', tmux_window = 'w1', started_at = datetime('now') WHERE id = ?").run(first);
    const before = database.prepare('SELECT * FROM runs ORDER BY id').all() as Array<Record<string, unknown>>;

    // Up to 107 only: what later migrations add to `runs` is theirs to show.
    applyMigrations(database, {}, 108);

    const after = database.prepare('SELECT * FROM runs ORDER BY id').all() as Array<Record<string, unknown>>;
    expect(after.map((row) => row.engine)).toEqual(['legacy', 'legacy']);
    expect(after.map((row) => ({ ...row, engine: undefined }))).toEqual(before.map((row) => ({ ...row, engine: undefined })));
    expect(after.map((row) => row.id)).toEqual([first, second]);
  });

  it('gives a new run legacy when no engine is named', () => {
    const database = through106();
    applyMigrations(database, {});
    const id = addRun(database, 1);
    expect((database.prepare('SELECT engine FROM runs WHERE id = ?').get(id) as { engine: string }).engine).toBe('legacy');
  });

  it('accepts steps and refuses a value it does not know', () => {
    const database = through106();
    applyMigrations(database, {});
    const id = addRun(database, 1);
    database.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(id);
    expect((database.prepare('SELECT engine FROM runs WHERE id = ?').get(id) as { engine: string }).engine).toBe('steps');
    expect(() => addRun(database, 2, 'open')).not.toThrow();
    expect(() => database.prepare("INSERT INTO runs (task_id, number, engine) VALUES (1, 3, 'bogus')").run()).toThrow(/CHECK/);
    expect(() => database.prepare("UPDATE runs SET engine = 'bogus' WHERE id = ?").run(id)).toThrow(/CHECK/);
  });
});
