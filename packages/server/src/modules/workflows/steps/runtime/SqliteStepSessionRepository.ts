import type { SqliteDatabase } from '../../../../shared/db/Database';
import type { RunRef } from '../../../runs/Run';
import { writeStepsRun } from '../../../runs/runWrite';
import type { StepState } from '../StepRow';
import type { StepReport } from './decideStepEnd';

/** Why a running row has not been handed over yet. */
const WAITING_FOR_PLACE = 'waiting_for_place';

/** What a row of `run_steps` holds about the conversation that carries it out. */
export interface StepSessionRow {
  id: number;
  run: RunRef;
  state: StepState;
  reason: string | null;
  sessionId: number | null;
  /** The message being waited on. */
  commandId: string | null;
  /** The turn of that message; null before it is written down. */
  turnState: string | null;
  /** What a report has to name to be taken for this row. */
  reportCode: string | null;
  report: StepReport | null;
  /** The message the report was made for. */
  reportTurn: string | null;
  /** The question of a report the run was told of. */
  toldQuestionId: string | null;
  askedAgain: boolean;
}

interface Row {
  id: number;
  runId: number;
  taskId: number;
  state: StepState;
  reason: string | null;
  sessionId: number | null;
  commandId: string | null;
  turnState: string | null;
  reportCode: string | null;
  report: string | null;
  reportTurn: string | null;
  toldQuestionId: string | null;
  askedAgain: number;
}

const SELECT = `SELECT s.id, s.run_id AS runId, r.task_id AS taskId, s.state, s.reason, s.session_id AS sessionId,
  s.command_id AS commandId, t.state AS turnState, s.report_code AS reportCode, s.report, s.report_turn AS reportTurn, s.told_question_id AS toldQuestionId, s.asked_again AS askedAgain
  FROM run_steps s JOIN runs r ON r.id = s.run_id LEFT JOIN session_turns t ON t.command_id = s.command_id`;

function toRow({ runId, taskId, report, askedAgain, ...row }: Row): StepSessionRow {
  return { ...row, run: { runId, taskId }, report: report === null ? null : JSON.parse(report) as StepReport, askedAgain: askedAgain === 1 };
}

export class SqliteStepSessionRepository {
  constructor(private db: SqliteDatabase) {}

  get(id: number): StepSessionRow | null {
    const row = this.db.prepare(`${SELECT} WHERE s.id = ?`).get(id) as Row | undefined;
    return row ? toRow(row) : null;
  }

  /** The row a conversation is working on now. */
  running(sessionId: number): StepSessionRow | null {
    const row = this.db.prepare(`${SELECT} WHERE s.session_id = ? AND s.state = 'running' ORDER BY s.id DESC`).get(sessionId) as Row | undefined;
    return row ? toRow(row) : null;
  }

  /** The conversation the latest earlier one of these steps had in this run. */
  previousSession(run: RunRef, stepIds: readonly string[], beforeId: number): number | null {
    const rows = this.db.prepare('SELECT step_id AS stepId, session_id AS sessionId FROM run_steps WHERE run_id = ? AND id < ? AND session_id IS NOT NULL ORDER BY id DESC')
      .all(run.runId, beforeId) as Array<{ stepId: string; sessionId: number }>;
    return rows.find((row) => stepIds.includes(row.stepId))?.sessionId ?? null;
  }

  /** False: the row is not running any more, and nothing is to be sent for it. */
  assign(run: RunRef, id: number, sessionId: number, commandId: string, reportCode: string): boolean {
    return this.write(run, 'session_id = ?, command_id = ?, report_code = ?, report = NULL, report_turn = NULL', [sessionId, commandId, reportCode], id);
  }

  /** The next message of the same conversation: the report before it does not speak for it. */
  nextCommand(run: RunRef, id: number, commandId: string, askedAgain: boolean): boolean {
    return this.write(run, 'command_id = ?, report = NULL, report_turn = NULL, asked_again = MAX(asked_again, ?)', [commandId, askedAgain ? 1 : 0], id);
  }

  setReport(run: RunRef, id: number, report: StepReport, commandId: string): void {
    this.write(run, 'report = ?, report_turn = ?', [JSON.stringify(report), commandId], id);
  }

  setToldQuestion(run: RunRef, id: number, questionId: string): void {
    this.write(run, 'told_question_id = ?', [questionId], id);
  }

  setNote(run: RunRef, id: number, note: string): void {
    this.write(run, 'note = ?', [note], id);
  }

  /** A row that says something else by now (it was stopped, or given up) keeps it. */
  setWaitingForPlace(run: RunRef, id: number, waiting: boolean): void {
    writeStepsRun(this.db, run, () => this.db.prepare("UPDATE run_steps SET reason = ? WHERE id = ? AND state = 'running' AND reason IS ?")
      .run(waiting ? WAITING_FOR_PLACE : null, id, waiting ? null : WAITING_FOR_PLACE));
  }

  private write(run: RunRef, sets: string, values: unknown[], id: number): boolean {
    return writeStepsRun(this.db, run, () => this.db.prepare(`UPDATE run_steps SET ${sets} WHERE id = ? AND state = 'running'`)
      .run(...values, id).changes > 0);
  }
}
