import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, openDatabase, type SqliteDatabase } from '../Database';

let db: SqliteDatabase;

beforeEach(() => {
  db = openDatabase(':memory:');
});

afterEach(() => db.close());

const columnsOf = (table: string) => (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name);

describe('migration 123: answer IDs', () => {
  it.each([
    ['wiki_proposals', ['answer_id']],
    ['runs', ['decision_answer_id']],
    ['held_answers', ['actor_class', 'actor_id']],
  ])('adds its columns to %s', (table, added) => {
    expect(columnsOf(table)).toEqual(expect.arrayContaining(added));
  });

  it('leaves the rows there are as they were', () => {
    const old = new Database(':memory:');
    old.pragma('foreign_keys = ON');
    applyMigrations(old, {}, 123);
    old.prepare("INSERT INTO projects (name) VALUES ('p')").run();
    old.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
    old.prepare("INSERT INTO runs (task_id, number, status) VALUES (1, 1, 'review')").run();
    old.prepare(`INSERT INTO wiki_proposals (folder, page_id, content, provenance_by, provenance_source, external, manual_reasons,
      conflict, secret_findings, status) VALUES ('global', 'p', 'c', 'agent', 's', 0, '[]', 'none', '[]', 'pending')`).run();
    old.prepare(`INSERT INTO held_answers (id, source, item_id, rev, title, answer, answer_hash, state, send_at)
      VALUES ('a', 'action', '1', '1', 't', '{}', 'h', 'returned', 5)`).run();
    const rows = () => ['runs', 'wiki_proposals', 'held_answers'].map((table) => old.prepare(`SELECT * FROM ${table}`).all() as object[]);
    const [runs, proposals, held] = rows();
    applyMigrations(old, {}, 124);
    expect(rows()).toEqual([
      runs.map((row) => ({ ...row, decision_answer_id: null })),
      proposals.map((row) => ({ ...row, answer_id: null })),
      held.map((row) => ({ ...row, actor_class: null, actor_id: null })),
    ]);
    old.close();
  });
});
