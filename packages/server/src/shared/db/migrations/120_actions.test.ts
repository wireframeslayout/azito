import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../Database';

let db: SqliteDatabase;

beforeEach(() => {
  db = openDatabase(':memory:');
  db.exec(`
    INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p');
    INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 't');
    INSERT INTO sessions (id, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode)
      VALUES (1, 1, 1, 'local', 'claude', 'h', '/work', 'default');
    INSERT INTO runs (id, task_id, number, status) VALUES (1, 1, 1, 'open');
    INSERT INTO actions (request_id, thread_id, run_id, session_id, kind, title, detail, options, evidence, irreversible)
      VALUES ('r', 1, 1, 1, 'todo', 't', '', '[]', '[]', 0);
  `);
});

afterEach(() => db.close());

const rows = () => db.prepare('SELECT run_id, session_id FROM actions').all();

describe('migration 120: actions', () => {
  it('keeps the action when its session and run are deleted, with both ids null', () => {
    db.prepare('DELETE FROM sessions WHERE id = 1').run();
    db.prepare('DELETE FROM runs WHERE id = 1').run();
    expect(rows()).toEqual([{ run_id: null, session_id: null }]);
  });

  it('deletes the action with its thread', () => {
    db.prepare('DELETE FROM tasks WHERE id = 1').run();
    expect(rows()).toEqual([]);
  });
});
