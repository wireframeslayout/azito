import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function before110(): Database.Database {
  const opened = new Database(':memory:');
  opened.pragma('foreign_keys = ON');
  applyMigrations(opened, {}, 110);
  opened.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  opened.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
  opened.prepare("INSERT INTO runs (task_id, number, status, engine) VALUES (1, 1, 'review', 'legacy')").run();
  db = opened;
  return opened;
}

function contents(database: Database.Database): Record<string, unknown[]> {
  const tables = database.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('_migrations', 'sqlite_sequence', 'run_steps') AND name NOT LIKE '%\\_fts%' ESCAPE '\\' ORDER BY name",
  ).all() as Array<{ name: string }>;
  return Object.fromEntries(tables.map(({ name }) => [name, database.prepare(`SELECT * FROM "${name}"`).all()]));
}

const insert = "INSERT INTO run_steps (run_id, step_id, attempt, lane, state) VALUES (1, 'a', 1, 0, ?)";

describe('migration 110: run_steps', () => {
  it('leaves what the existing tables hold unchanged', () => {
    const database = before110();
    const before = contents(database);
    // Up to this one: later migrations add tables of their own.
    applyMigrations(database, {}, 111);
    expect(contents(database)).toEqual(before);
  });

  it('refuses an unknown state and a second row for the same request', () => {
    const database = before110();
    applyMigrations(database, {});
    expect(() => database.prepare(insert).run('bogus')).toThrow(/CHECK/);
    database.prepare(insert).run('running');
    expect(() => database.prepare(insert).run('done')).toThrow(/UNIQUE/);
  });

  it('removes the rows with their run', () => {
    const database = before110();
    applyMigrations(database, {});
    database.prepare(insert).run('running');
    database.prepare('DELETE FROM runs WHERE id = 1').run();
    expect(database.prepare('SELECT COUNT(*) AS n FROM run_steps').get()).toEqual({ n: 0 });
  });
});
