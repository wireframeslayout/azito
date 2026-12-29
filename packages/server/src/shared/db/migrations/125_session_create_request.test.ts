import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations, type SqliteDatabase } from '../Database';

let db: SqliteDatabase;

beforeEach(() => {
  db = new Database(':memory:');
  applyMigrations(db, {}, 125);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
});

afterEach(() => db.close());

const insert = (number: number) => db.prepare(`
  INSERT INTO sessions (number, project_id, server_name, harness, harness_session_id, cwd, permission_mode)
  VALUES (?, 1, 'local', 'claude', ?, '/w', 'default')
`).run(number, `h${number}`);

describe('migration 125: the request that made a conversation', () => {
  it('applies beside later migrations, and takes one ID once', () => {
    applyMigrations(db, {});
    insert(1);
    insert(2);
    const mark = db.prepare('UPDATE sessions SET create_request_id = ? WHERE number = ?');
    mark.run('a', 1);
    expect(() => mark.run('a', 2)).toThrow(/UNIQUE/);
  });
});
