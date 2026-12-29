import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stepToolServices } from '../../../../app/createStepExecution';
import { applyMigrations } from '../../../../shared/db/Database';
import { SqliteStepSessionRepository } from './SqliteStepSessionRepository';
import { SqliteStepsRunStore } from '../SqliteStepsRunStore';
import { StepReports } from './StepReports';

let db: Database.Database;
let rows: SqliteStepSessionRepository;
let reports: StepReports;
let own: number;

function session(number: number, projectId: number): number {
  return Number(db.prepare(`INSERT INTO sessions (number, project_id, server_name, harness, harness_session_id, cwd, permission_mode, for_step)
    VALUES (?, ?, 'local', 'claude', ?, '/w', 'bypassPermissions', 1)`).run(number, projectId, `h${number}`).lastInsertRowid);
}

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p'), ('q')").run();
  db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
  db.prepare("INSERT INTO runs (task_id, number, status, engine) VALUES (1, 1, 'running', 'steps')").run();
  own = session(1, 1);
  db.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state, session_id, command_id, report_code) VALUES (1, 'a', 1, 0, 'running', ?, 'c1', 'k1')").run(own);
  db.prepare("INSERT INTO session_commands (id, session_id, generation, kind, state) VALUES ('c1', ?, 0, 'user', 'received')").run(own);
  db.prepare("INSERT INTO session_turns (session_id, command_id, turn_kind, state) VALUES (?, 'c1', 'step', 'running')").run(own);
  rows = new SqliteStepSessionRepository(db);
  reports = new StepReports(rows, new SqliteStepsRunStore(db));
});

afterEach(() => db.close());

const refusal = (work: () => unknown): string => {
  try {
    work();
  } catch (err) {
    return (err as { code: string }).code;
  }
  return 'taken';
};

describe('StepReports', () => {
  it('records the report for the message being waited on; a second one takes its place', () => {
    expect(reports.hasRunningStep(own)).toBe(true);
    reports.report(own, { code: 'k1', outcome: 'done', summary: 'first' });
    reports.report(own, { code: 'k1', outcome: 'failed', summary: 'second', reason: 'broke' });
    expect(rows.get(1)).toMatchObject({ reportTurn: 'c1', report: { outcome: 'failed', summary: 'second', reason: 'broke', question: null } });
  });

  it('refuses the code of another step, and a report about a message claude has not begun on', () => {
    expect(refusal(() => reports.report(own, { code: 'old', outcome: 'done', summary: 's' }))).toBe('step_not_running');
    const turn = (state: string) => db.prepare("UPDATE session_turns SET state = ? WHERE command_id = 'c1'").run(state);
    turn('accepted');
    expect(refusal(() => reports.report(own, { code: 'k1', outcome: 'done', summary: 's' }))).toBe('step_not_running');
    db.prepare("DELETE FROM session_turns WHERE command_id = 'c1'").run();
    expect(refusal(() => reports.report(own, { code: 'k1', outcome: 'done', summary: 's' }))).toBe('step_not_running');
    expect(rows.get(1)!.report).toBeNull();
  });

  it('lets a question be put again until the run is told of it, and keeps it from then on', () => {
    reports.report(own, { code: 'k1', outcome: 'question', summary: 's', question: 'first' });
    db.prepare("UPDATE session_turns SET state = 'completed' WHERE command_id = 'c1'").run();
    reports.report(own, { code: 'k1', outcome: 'question', summary: 's', question: 'Which?' });
    rows.setToldQuestion({ taskId: 1, runId: 1 }, 1, rows.get(1)!.report!.questionId);
    expect(refusal(() => reports.report(own, { code: 'k1', outcome: 'done', summary: 's' }))).toBe('awaiting_answer');
    expect(rows.get(1)!.report).toMatchObject({ outcome: 'question', question: 'Which?' });
  });

  it('refuses the conversation of no step, another project\'s too', () => {
    const other = session(2, 2);
    expect(reports.hasRunningStep(other)).toBe(false);
    expect(refusal(() => reports.report(other, { code: 'k1', outcome: 'done', summary: 's' }))).toBe('step_not_running');
    expect(rows.get(1)!.report).toBeNull();
  });

  it('refuses a report after the step ended', () => {
    db.prepare("UPDATE run_steps SET state = 'cancelled' WHERE id = 1").run();
    expect(refusal(() => reports.report(own, { code: 'k1', outcome: 'done', summary: 's' }))).toBe('step_not_running');
  });

  it('takes 4,000 characters and says how long a longer summary is', () => {
    expect(refusal(() => reports.report(own, { code: 'k1', outcome: 'done', summary: 'あ'.repeat(4000) }))).toBe('taken');
    expect(() => reports.report(own, { code: 'k1', outcome: 'done', summary: 'x'.repeat(4001) })).toThrow('summary is 4001 characters');
  });

  it('needs the reason of a failure and the question of a question', () => {
    expect(refusal(() => reports.report(own, { code: 'k1', outcome: 'failed', summary: 's' }))).toBe('missing_field');
    expect(refusal(() => reports.report(own, { code: 'k1', outcome: 'question', summary: 's', question: ' ' }))).toBe('missing_field');
  });

  it('takes in what the runner wrote before it judges a report of a message not known to be begun', async () => {
    db.prepare("UPDATE session_turns SET state = 'accepted' WHERE command_id = 'c1'").run();
    const caughtUp: number[] = [];
    const tool = stepToolServices(reports, async (sessionId) => {
      caughtUp.push(sessionId);
      db.prepare("UPDATE session_turns SET state = 'running' WHERE command_id = 'c1'").run();
    });
    await tool.report(own, { code: 'k1', outcome: 'done', summary: 's' });
    await tool.report(own, { code: 'k1', outcome: 'done', summary: 'again' });
    expect(caughtUp).toEqual([own]);
    expect(rows.get(1)!.report).toMatchObject({ summary: 'again' });
  });
});
