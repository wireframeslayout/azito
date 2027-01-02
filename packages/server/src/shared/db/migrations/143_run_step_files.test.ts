import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations } from '../Database';

let database: Database.Database;
afterEach(() => database.close());

describe('migration 143: the files of a step', () => {
  it('knows nothing of the rows made before it', () => {
    database = new Database(':memory:');
    applyMigrations(database, {}, 143);
    database.pragma('foreign_keys = OFF');
    database.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state) VALUES (1, 'push', 1, 0, 'done')").run();
    database.prepare("INSERT INTO run_item_attempts (item_id, number, kind, start_request_id) VALUES (1, 1, 'fix', 'r')").run();
    applyMigrations(database, {}, 144);
    expect(database.prepare('SELECT push_base AS pushBase, files, untracked_files AS untracked FROM run_steps').get())
      .toEqual({ pushBase: null, files: null, untracked: null });
    expect(database.prepare('SELECT fix_again AS fixAgain FROM run_item_attempts').get()).toEqual({ fixAgain: 0 });
  });
});
