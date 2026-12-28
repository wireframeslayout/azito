import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

describe('migration 111: step reports', () => {
  it('adds the columns with what rows made before it read as', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applyMigrations(db, {}, 111);
    db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
    db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
    db.prepare("INSERT INTO runs (task_id, number, status, engine) VALUES (1, 1, 'running', 'steps')").run();
    db.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state) VALUES (1, 'a', 1, 0, 'running')").run();
    db.prepare(`INSERT INTO sessions (number, project_id, server_name, harness, harness_session_id, cwd, permission_mode)
      VALUES (1, 1, 'local', 'claude', 'h', '/w', 'bypassPermissions')`).run();
    applyMigrations(db, {});
    expect(db.prepare('SELECT report_code AS code, report, report_turn AS reportTurn, told_question_id AS told, asked_again AS askedAgain, note FROM run_steps').get())
      .toEqual({ code: null, report: null, reportTurn: null, told: null, askedAgain: 0, note: null });
    expect(db.prepare('SELECT for_step AS forStep, last_result AS lastResult, schedules_left AS left FROM sessions').get()).toEqual({ forStep: 0, lastResult: null, left: 0 });
    db.close();
  });
});
