import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations } from '../Database';

let database: Database.Database;
afterEach(() => database.close());

describe('migration 145: the profile of a start and who wrote a reason', () => {
  it('leaves both unknown on the rows made before it', () => {
    database = new Database(':memory:');
    applyMigrations(database, {}, 145);
    database.pragma('foreign_keys = OFF');
    database.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state, reason) VALUES (1, 'plan', 1, 0, 'confirm', 'x')").run();
    applyMigrations(database, {}, 146);
    expect(database.prepare('SELECT reason_by_agent AS byAgent FROM run_steps').get()).toEqual({ byAgent: null });
    expect(database.prepare("SELECT name FROM pragma_table_info('runs') WHERE name = 'default_profile'").all()).toHaveLength(1);
  });
});
