import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations } from '../Database';

describe('migration 132', () => {
  it('takes no row there is to be waiting for a stop', () => {
    const db = new Database(':memory:');
    applyMigrations(db, {}, 133);
    db.exec("INSERT INTO projects (id, name) VALUES (1, 'p')");
    db.exec("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 't')");
    db.exec('INSERT INTO runs (id, task_id, number) VALUES (1, 1, 1)');
    db.exec("INSERT INTO run_steps (run_id, step_id, attempt, lane, state, started_at) VALUES (1, 'a', 1, 0, 'cancelled', datetime('now'))");
    expect(db.prepare('SELECT stop_pending AS pending FROM run_steps').get()).toEqual({ pending: 0 });
  });
});
