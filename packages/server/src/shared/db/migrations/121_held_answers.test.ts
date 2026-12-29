import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../Database';

let db: SqliteDatabase;

beforeEach(() => {
  db = openDatabase(':memory:');
});

afterEach(() => db.close());

const insert = (id: string, state: string) => db.prepare(`
  INSERT INTO held_answers (id, source, item_id, rev, answer_hash, state, send_at) VALUES (?, 'action', '1', '1', 'h', ?, 0)
`).run(id, state);

describe('migration 121: held answers', () => {
  it('allows one held or sending answer per item, beside any number of finished ones', () => {
    insert('a', 'sent');
    insert('b', 'returned');
    insert('c', 'sending');
    expect(() => insert('d', 'held')).toThrow(/UNIQUE/);
  });

  it('gives pending requests the ID of the answer', () => {
    expect((db.pragma('table_info(pending_requests)') as Array<{ name: string }>).map((column) => column.name)).toContain('answer_id');
  });
});
