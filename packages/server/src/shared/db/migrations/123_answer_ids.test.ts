import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../Database';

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
});
