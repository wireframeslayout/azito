import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { up } from './130_cli_record_conversation';

describe('migration 130', () => {
  it('does not say of the rows there are which conversation their place is of', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE sessions (id INTEGER PRIMARY KEY, cli_record_offset INTEGER)');
    db.exec('INSERT INTO sessions (id, cli_record_offset) VALUES (1, 40)');
    up(db);
    expect(db.prepare('SELECT * FROM sessions').get()).toEqual({ id: 1, cli_record_offset: 40, cli_record_conversation: null });
  });
});
