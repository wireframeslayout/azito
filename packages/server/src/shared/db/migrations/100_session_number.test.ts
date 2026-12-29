import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import { foreignKeyViolations, GENERATION_CHECKS, takeBaseline } from '../generation/checks';
import { takeWindowNumber } from '../windowNumber';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function through99(): Database.Database {
  const opened = new Database(':memory:');
  opened.pragma('foreign_keys = ON');
  applyMigrations(opened, {}, 100);
  opened.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  db = opened;
  return opened;
}

function addWindow(database: Database.Database, id?: number): number {
  const sql = id === undefined
    ? "INSERT INTO windows (owner_type, project_id, server_name, tmux_target) VALUES ('project', 1, 'local', ?)"
    : "INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target) VALUES (?, 'project', 1, 'local', ?)";
  const args = id === undefined ? [`local:${String(Math.random())}`] : [id, `local:${id}`];
  return Number(database.prepare(sql).run(...args).lastInsertRowid);
}

function addSession(database: Database.Database, harnessSessionId: string, number?: number): number {
  if (number !== undefined) {
    return Number(database.prepare("INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode, number) VALUES (1, 'local', 'claude', ?, '/tmp', 'default', ?)").run(harnessSessionId, number).lastInsertRowid);
  }
  return Number(database.prepare("INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (1, 'local', 'claude', ?, '/tmp', 'default')").run(harnessSessionId).lastInsertRowid);
}

const numbers = (database: Database.Database): Array<{ id: number; number: number }> =>
  database.prepare('SELECT id, number FROM sessions ORDER BY id').all() as Array<{ id: number; number: number }>;

const seqOf = (database: Database.Database, name: string): number | undefined =>
  (database.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(name) as { seq: number } | undefined)?.seq;

describe('migration 100: a chat has a W-number shared with windows', () => {
  it('numbers existing chats after the last window and leaves windows as they are', () => {
    const database = through99();
    expect(addWindow(database, 10)).toBe(10);
    expect(addWindow(database, 20)).toBe(20);
    const first = addSession(database, 'a');
    const second = addSession(database, 'b');
    const third = addSession(database, 'c');

    applyMigrations(database, {});

    expect((database.prepare('SELECT id FROM windows ORDER BY id').all() as Array<{ id: number }>).map((row) => row.id)).toEqual([10, 20]);
    expect(numbers(database)).toEqual([
      { id: first, number: 21 },
      { id: second, number: 22 },
      { id: third, number: 23 },
    ]);
    expect(seqOf(database, 'windows')).toBe(23);
  });

  it('starts at 1 when there is no window yet', () => {
    const database = through99();
    expect(seqOf(database, 'windows')).toBe(0);
    const session = addSession(database, 'a');

    applyMigrations(database, {});

    expect(numbers(database)).toEqual([{ id: session, number: 1 }]);
    expect(seqOf(database, 'windows')).toBe(1);
    expect(addWindow(database)).toBe(2);
  });

  it('hands the same sequence to a new window and a new chat', () => {
    const database = through99();
    addWindow(database, 20);
    addSession(database, 'a');
    applyMigrations(database, {});

    expect(addWindow(database)).toBe(22);
    expect(takeWindowNumber(database)).toBe(23);
    expect(addWindow(database)).toBe(24);
  });

  it('does not give a deleted or archived chat number to another one', () => {
    const database = through99();
    addWindow(database, 5);
    addSession(database, 'a');
    applyMigrations(database, {});
    const last = addSession(database, 'b', takeWindowNumber(database));
    const lastNumber = numbers(database).at(-1)!.number;
    expect(lastNumber).toBe(7);
    expect(last).toBeGreaterThan(0);

    database.prepare('DELETE FROM sessions WHERE id = ?').run(last);
    database.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = 1").run();
    expect(takeWindowNumber(database)).toBe(8);
    database.prepare('DELETE FROM windows').run();
    expect(addWindow(database)).toBe(9);
  });

  it('refuses a duplicate number', () => {
    const database = through99();
    addWindow(database, 5);
    addSession(database, 'a');
    applyMigrations(database, {});
    expect(() => addSession(database, 'b', 6)).toThrow(/UNIQUE/);
  });

  it('passes every check of a build', () => {
    const database = through99();
    addWindow(database, 30);
    addSession(database, 'a');
    addSession(database, 'b');
    const sourceViolations = foreignKeyViolations(database);
    const baseline = takeBaseline(database);

    applyMigrations(database, {});

    for (const check of GENERATION_CHECKS) expect(() => check.run({ copy: database, baseline, sourceViolations, appliedBefore: new Set() }), check.name).not.toThrow();
  });
});

describe('takeWindowNumber', () => {
  it('starts at 1 without a windows row and adds up from there', () => {
    const database = new Database(':memory:');
    db = database;
    database.exec('CREATE TABLE sample (id INTEGER PRIMARY KEY AUTOINCREMENT)');
    expect(takeWindowNumber(database)).toBe(1);
    expect(takeWindowNumber(database)).toBe(2);
  });
});
