import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations } from '../Database';

let database: Database.Database;
afterEach(() => database.close());

describe('migration 144: the clearing of a fire\'s worktree', () => {
  it('leaves the fires made before it without a mark, so that nothing of them is cleared', () => {
    database = new Database(':memory:');
    applyMigrations(database, {}, 144);
    database.pragma('foreign_keys = OFF');
    database.prepare(`INSERT INTO automation_fires (automation_id, automation_rev, number, kind, state, input_json, start_request_id)
      VALUES (1, 1, 1, 'trial', 'reserved', '{}', 'r')`).run();
    applyMigrations(database, {}, 145);
    expect(database.prepare('SELECT worktree_cleanup AS cleanup, worktree_path AS path FROM automation_fires').get())
      .toEqual({ cleanup: null, path: null });
    expect(() => database.prepare("UPDATE automation_fires SET worktree_cleanup = 'bogus'").run()).toThrow(/CHECK/);
  });
});
