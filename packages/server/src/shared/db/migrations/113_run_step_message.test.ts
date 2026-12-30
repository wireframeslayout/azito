import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import * as m110 from './110_run_steps';
import * as m113 from './113_run_step_message';

describe('113_run_step_message', () => {
  it('adds the message of a step and the planned branch of a run', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE runs (id INTEGER PRIMARY KEY)');
    m110.up(db);
    m113.up(db);
    const columnsOf = (table: string) => (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>)
      .map((column) => column.name);
    expect(columnsOf('run_steps')).toContain('command_text');
    expect(columnsOf('runs')).toContain('worktree_planned_branch');
    db.close();
  });

  it('leaves the runs there are as they were, with no branch written down', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applyMigrations(db, {}, 113);
    db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
    db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
    db.prepare("INSERT INTO runs (task_id, number, status) VALUES (1, 1, 'review')").run();
    const before = db.prepare('SELECT * FROM runs').all() as Array<Record<string, unknown>>;
    applyMigrations(db, {});
    expect(db.prepare('SELECT * FROM runs').all()).toEqual(before.map((row) => ({ ...row, worktree_planned_branch: null, decision_answer_id: null, approval_round: 0, read_only_baseline: null })));
    db.close();
  });
});
