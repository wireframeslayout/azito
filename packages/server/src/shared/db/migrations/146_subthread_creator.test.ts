import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations } from '../Database';

let database: Database.Database;
afterEach(() => database.close());

describe('migration 146: the conversation that made a sub-thread', () => {
  it('leaves it unknown on the rows made before it', () => {
    database = new Database(':memory:');
    applyMigrations(database, {}, 146);
    database.pragma('foreign_keys = OFF');
    database.prepare("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 't')").run();
    applyMigrations(database, {}, 147);
    expect(database.prepare('SELECT created_by_session_id AS session FROM tasks').get()).toEqual({ session: null });
  });
});
