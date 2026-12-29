import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { up } from './109_session_fork';

describe('migration 109', () => {
  it('leaves the rows there are not forked, keeps one request ID once, and forgets only the row of a deleted source', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE sessions (id INTEGER PRIMARY KEY)');
    db.exec('INSERT INTO sessions (id) VALUES (1)');
    up(db);
    expect(db.prepare('SELECT * FROM sessions').get()).toEqual({ id: 1, forked_from_session_id: null, fork_source: null, fork_request_id: null });

    db.exec("INSERT INTO sessions VALUES (2, 1, '{}', 'r'), (3, 1, '{}', NULL), (4, 1, '{}', NULL)");
    expect(() => db.exec("INSERT INTO sessions VALUES (5, 1, '{}', 'r')")).toThrow(/UNIQUE/);
    db.prepare('DELETE FROM sessions WHERE id = ?').run(1);
    expect(db.prepare('SELECT forked_from_session_id AS source, fork_source AS kept FROM sessions WHERE id = 2').get()).toEqual({ source: null, kept: '{}' });
  });
});
