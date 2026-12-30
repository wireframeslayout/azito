import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, openDatabase, type SqliteDatabase } from '../Database';
import * as m125 from './125_session_create_request';
import * as m126 from './126_step_decision';
import * as m127 from './127_thread_reference_artifact';
import * as m128 from './128_approval_round';

let db: SqliteDatabase;

afterEach(() => db.close());

const columnsOf = (table: string) => (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name);

describe('migration 124: delivery of answers', () => {
  it('adds its columns', () => {
    db = openDatabase(':memory:');
    expect(columnsOf('actions')).toEqual(expect.arrayContaining(['delivery_reason', 'answer_seq', 'delivery_command_id']));
  });

  it('applies to a database that took the later migrations before it existed, and keeps its rows', () => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applyMigrations(db, {}, 124);
    for (const later of [m125, m126, m127, m128]) {
      later.up(db);
      db.prepare('INSERT INTO _migrations (version, description) VALUES (?, ?)').run(later.version, later.description);
    }
    db.prepare("INSERT INTO tasks (title) VALUES ('t')").run();
    db.prepare(`INSERT INTO actions (request_id, thread_id, kind, title, detail, options, evidence, irreversible, state)
      VALUES ('r', 1, 'todo', 't', '', '[]', '[]', 0, 'answered')`).run();

    applyMigrations(db, {});

    expect(db.prepare('SELECT request_id, state, delivery_reason, answer_seq FROM actions').all())
      .toEqual([{ request_id: 'r', state: 'answered', delivery_reason: null, answer_seq: null }]);
  });
});
