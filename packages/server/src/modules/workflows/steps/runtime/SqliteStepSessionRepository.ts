import type { SqliteDatabase } from '../../../../shared/db/Database';
import type { RunRef } from '../../../runs/Run';
import { writeStepsRun } from '../../../runs/runWrite';
import type { StepState } from '../StepRow';
import type { StepReport } from './decideStepEnd';
import { hubPart } from '../reasonParts';

/** Why a running row has not been handed over yet. */

const WAITING_FOR_PLACE = 'waiting_for_place';

/** What a row of `run_steps` holds about the conversation that carries it out. */
export interface StepSessionRow {
  id: number;
  run: RunRef;
  stepId: string;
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
  /** The message being waited on, kept until the conversation has written it down. Never shown or logged. */
  commandText: string | null;
  /** The question and answer being handed over (JSON). */
  deliveringAnswer: string | null;
  /** What the latest message of the conversation is, this row's or a later one. */
  lastTurnKind: string | null;
}

interface Row {
  id: number;
  runId: number;
  taskId: number;
  stepId: string;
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
  commandText: string | null;
  deliveringAnswer: string | null;
  lastTurnKind: string | null;
}

const LAST_TURN_KIND = '(SELECT turn_kind FROM session_turns WHERE session_id = s.session_id ORDER BY id DESC LIMIT 1)';

const SELECT = `SELECT s.id, s.run_id AS runId, r.task_id AS taskId, s.step_id AS stepId, s.state, s.reason, s.session_id AS sessionId,
  s.command_id AS commandId, t.state AS turnState, s.report_code AS reportCode, s.report, s.report_turn AS reportTurn, s.told_question_id AS toldQuestionId, s.asked_again AS askedAgain,
  s.command_text AS commandText, s.delivering_answer AS deliveringAnswer,
  ${LAST_TURN_KIND} AS lastTurnKind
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
  assign(run: RunRef, id: number, sessionId: number, commandId: string, reportCode: string, text: string): boolean {
    return this.write(run, 'session_id = ?, command_id = ?, command_text = ?, report_code = ?, report = NULL, report_turn = NULL',
      [sessionId, commandId, text, reportCode], id);
  }

  /** Written with the first message of a push step: what is committed after it is what the step added. */
  setPushBase(run: RunRef, id: number, commit: string): void {
    this.write(run, 'push_base = ?', [commit], id);
  }

  /** The next message of the same conversation: the report before it does not speak for it. */
  nextCommand(run: RunRef, id: number, commandId: string, askedAgain: boolean, text: string): boolean {
    return this.write(run, 'command_id = ?, command_text = ?, report = NULL, report_turn = NULL, asked_again = MAX(asked_again, ?)',
      [commandId, text, askedAgain ? 1 : 0], id);
  }

  /** As `nextCommand`, for what a push step lacks: written in one with the message, so that it is said once. */
  tellMissing(run: RunRef, id: number, commandId: string, text: string): boolean {
    return this.write(run, 'command_id = ?, command_text = ?, report = NULL, report_turn = NULL, push_check = NULL, push_told = 1',
      [commandId, text], id);
  }

  /** Drops the message once its conversation has it, whatever has become of the row. */
  clearRecordedText(run: RunRef, id: number): void {
    writeStepsRun(this.db, run, () => this.db.prepare(`UPDATE run_steps SET command_text = NULL
      WHERE id = ? AND EXISTS (SELECT 1 FROM session_turns WHERE command_id = run_steps.command_id)`).run(id));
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
    const parts = waiting ? JSON.stringify([hubPart(WAITING_FOR_PLACE)]) : null;
    writeStepsRun(this.db, run, () => this.db.prepare("UPDATE run_steps SET reason = ?, reason_parts = ? WHERE id = ? AND state = 'running' AND reason IS ?")
      .run(waiting ? WAITING_FOR_PLACE : null, parts, id, waiting ? null : WAITING_FOR_PLACE));
  }

  private write(run: RunRef, sets: string, values: unknown[], id: number): boolean {
    return writeStepsRun(this.db, run, () => this.db.prepare(`UPDATE run_steps SET ${sets} WHERE id = ? AND state = 'running'`)
      .run(...values, id).changes > 0);
  }
}
