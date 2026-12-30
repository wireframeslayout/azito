import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations, type SqliteDatabase } from '../Database';

let db: SqliteDatabase;

beforeEach(() => {
  db = new Database(':memory:');
  applyMigrations(db, {}, 127);
  db.prepare("INSERT INTO tasks (id, title) VALUES (1, 't')").run();
});

afterEach(() => db.close());

/** The columns an earlier version of the hub writes. */
const insert = (key: string) => db.prepare(`
  INSERT INTO thread_references (thread_id, kind, target, target_key, title, automatic, created_by_kind)
  VALUES (1, 'url', '{}', ?, 'a title', 0, 'operator')
`).run(key);

const rows = () => db.prepare('SELECT * FROM thread_references ORDER BY id').all() as Record<string, unknown>[];

describe('migration 127: thread reference artifact mark', () => {
  it('leaves the references there as they were, unmarked', () => {
    insert('a');
    const before = rows();
    applyMigrations(db, {});
    expect(rows()).toEqual(before.map((row) => ({ ...row, artifact: 0 })));
  });

  it('takes the writes of an earlier version, which keep a mark, and nothing but 0 or 1', () => {
    applyMigrations(db, {});
    insert('a');
    db.prepare('UPDATE thread_references SET artifact = 1').run();
    db.prepare("UPDATE thread_references SET title = 'renamed'").run();
    insert('b');
    expect(rows().map((row) => row.artifact)).toEqual([1, 0]);
    expect(() => db.prepare('UPDATE thread_references SET artifact = 2').run()).toThrow(/CHECK/);
    expect(() => db.prepare('UPDATE thread_references SET artifact = NULL').run()).toThrow(/NOT NULL/);
  });
});
