import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations } from '../Database';

describe('migration 131', () => {
  it('leaves the runs there are without a request, and takes a request once', () => {
    const db = new Database(':memory:');
    applyMigrations(db, {}, 132);
    db.exec("INSERT INTO projects (id, name) VALUES (1, 'p')");
    db.exec("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 't')");
    db.exec('INSERT INTO runs (id, task_id, number) VALUES (1, 1, 1), (2, 1, 2)');
    expect(db.prepare('SELECT start_request_id AS id, start_request_hash AS hash FROM runs WHERE id = 1').get()).toEqual({ id: null, hash: null });
    db.exec("UPDATE runs SET start_request_id = 'r' WHERE id = 1");
    expect(() => db.exec("UPDATE runs SET start_request_id = 'r' WHERE id = 2")).toThrow(/UNIQUE/);
  });
});
