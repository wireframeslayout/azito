import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

describe('126_step_decision', () => {
  it('leaves the rows there are as they were, with no answer ID, also where 127 was applied first', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applyMigrations(db, {}, 126);
    db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
    db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
    db.prepare("INSERT INTO runs (task_id, number, status, engine) VALUES (1, 1, 'running', 'steps')").run();
    db.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state) VALUES (1, 'a', 1, 0, 'confirm')").run();
    const before = db.prepare('SELECT * FROM run_steps').all() as Array<Record<string, unknown>>;
    applyMigrations(db, {}, 128);
    expect(db.prepare('SELECT * FROM run_steps').all()).toEqual(before.map((row) => ({ ...row, decision_answer_id: null })));
    expect(db.prepare('SELECT version FROM _migrations WHERE version = 126').get()).toEqual({ version: 126 });
    db.close();
  });
});
