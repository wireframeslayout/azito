import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

describe('129_read_only_steps', () => {
  it('applies to a database that 128 went into first, and leaves its rows as they were', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applyMigrations(db, {}, 129);
    expect(db.prepare('SELECT MAX(version) AS v FROM _migrations').get()).toEqual({ v: 128 });
    db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
    db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
    db.prepare("INSERT INTO runs (task_id, number, status) VALUES (1, 1, 'review')").run();
    db.prepare(`INSERT INTO sessions (number, project_id, server_name, harness, harness_session_id, cwd, permission_mode, for_step)
      VALUES (1, 1, 'local', 'claude', 'a', '/w', 'default', 1)`).run();
    const runs = db.prepare('SELECT * FROM runs').all() as Array<Record<string, unknown>>;
    const sessions = db.prepare('SELECT * FROM sessions').all() as Array<Record<string, unknown>>;
    applyMigrations(db, {}, 130);
    expect(db.prepare('SELECT * FROM runs').all()).toEqual(runs.map((row) => ({ ...row, read_only_baseline: null })));
    expect(db.prepare('SELECT * FROM sessions').all()).toEqual(sessions.map((row) => ({ ...row, no_file_tools: 0 })));
    db.close();
  });
});
