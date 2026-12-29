import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { up } from './114_session_schedule_handoff';

describe('migration 114', () => {
  it('says of the rows there are that where the CLI began is not known and nothing is doubted', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE sessions (id INTEGER PRIMARY KEY)');
    db.exec('INSERT INTO sessions (id) VALUES (1)');
    up(db);
    expect(db.prepare('SELECT * FROM sessions').get()).toEqual({ id: 1, cli_record_offset: null, schedules_unknown: 0 });
  });
});
