import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

describe('migration 136: run_items.decision_answer_id', () => {
  it('leaves the items there are without an answer', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applyMigrations(db, {}, 136);
    db.exec(`
      INSERT INTO projects (id, name) VALUES (1, 'p');
      INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'parent'), (2, 1, 'child');
      INSERT INTO runs (id, task_id, number) VALUES (1, 1, 1);
      INSERT INTO run_steps (id, run_id, step_id, attempt, lane, state) VALUES (1, 1, 'items', 1, 0, 'running');
      INSERT INTO run_items (run_step_id, seq, thread_id, after_json, fingerprint, state) VALUES (1, 0, 2, '[]', 'x', 'waiting');
    `);

    applyMigrations(db, {}, 137);

    expect(db.prepare('SELECT state, decision_answer_id AS answer FROM run_items').get()).toEqual({ state: 'waiting', answer: null });
  });
});
