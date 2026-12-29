import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { up } from './112_session_windows';

describe('migration 112', () => {
  it('takes over the window a conversation is in, and forgets a deleted conversation', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE sessions (id INTEGER PRIMARY KEY, window_id INTEGER)');
    db.exec('INSERT INTO sessions VALUES (1, 7), (2, NULL)');
    up(db);
    expect(db.prepare('SELECT * FROM session_windows').all()).toEqual([{ session_id: 1, window_id: 7 }]);
    db.prepare('DELETE FROM sessions WHERE id = ?').run(1);
    expect(db.prepare('SELECT * FROM session_windows').all()).toEqual([]);
  });
});
