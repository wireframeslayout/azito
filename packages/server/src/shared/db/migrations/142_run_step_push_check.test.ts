import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations } from '../Database';

let database: Database.Database;
afterEach(() => database.close());

describe('migration 142: the check of a push step', () => {
  it('gives the rows made before it no check and nothing told', () => {
    database = new Database(':memory:');
    applyMigrations(database, {}, 142);
    database.pragma('foreign_keys = OFF');
    database.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state) VALUES (1, 'push', 1, 0, 'running')").run();
    applyMigrations(database, {}, 143);
    expect(database.prepare('SELECT push_check AS pushCheck, push_told AS pushTold FROM run_steps').get())
      .toEqual({ pushCheck: null, pushTold: 0 });
    expect(() => database.prepare("UPDATE run_steps SET push_check = 'bogus'").run()).toThrow(/CHECK/);
  });
});
