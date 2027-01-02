import type { StepFiles } from '@azito/contract';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { hubPart, reasonPartsOf, renderReason, type ReasonPart } from './reasonParts';
import type { PushCheckState, StepRow, StepState } from './StepRow';

const COLUMNS = `id, run_id AS runId, step_id AS stepId, attempt, lane, state, profile, reason, summary, choice, comment,
  caused_by AS causedBy, ended_at AS endedAt, answered_question_id AS answeredQuestionId,
  decision_answer_id AS decisionAnswerId, push_check AS pushCheck, push_told AS pushTold, push_base AS pushBase, files`;

type Stored<R extends StepRow> = Omit<R, 'pushTold' | 'files'> & { pushTold: number; files: string | null };

const toRow = <R extends StepRow>(row: Stored<R>): R => (
  { ...row, pushTold: row.pushTold === 1, files: row.files === null ? null : JSON.parse(row.files) as StepFiles }
) as R;

export interface NewStepRow {
  runId: number;
  stepId: string;
  attempt: number;
  lane: number;
  state: 'running' | 'confirm';
  profile: string | null;
  reason: string | null;
  comment: string | null;
  causedBy: number | null;
}

export interface StepRowChange {
  state?: StepState;
  /** Writes the row's `reason` and its parts together. */
  reason?: readonly ReasonPart[];
  summary?: string | null;
  choice?: string;
  answeredQuestionId?: string;
  decisionAnswerId?: string;
  /** The question and answer being handed over (JSON); cleared by `markDelivered`. Says so only while the row is `running`: one that was given up or stopped keeps it for a person to read. */
  deliveringAnswer?: string;
  pushCheck?: PushCheckState | null;
  pushTold?: 1;
  files?: StepFiles | null;
  /** All the untracked paths behind `files`, for what is accepted of them later; null: too many to be kept. */
  untrackedFiles?: readonly string[] | null;
  /** Marks now as the time the partner's result arrived. */
  ended?: true;
}

const CHANGE_COLUMNS = [
  ['state', 'state'], ['summary', 'summary'], ['choice', 'choice'],
  ['answeredQuestionId', 'answered_question_id'], ['deliveringAnswer', 'delivering_answer'],
  ['decisionAnswerId', 'decision_answer_id'], ['pushCheck', 'push_check'], ['pushTold', 'push_told'],
  ['files', 'files'], ['untrackedFiles', 'untracked_files'],
] as const;

const stored = (value: string | number | object | null | undefined): string | number | null | undefined => (
  typeof value === 'object' && value !== null ? JSON.stringify(value) : value
);

/** A row with what a person who is asked about it is shown. */
export interface WaitingStepRow extends StepRow {
  startedAt: string;
  sessionId: number | null;
  /** The W-number of the conversation. */
  sessionNumber: number | null;
  /** `reason_parts` as kept; read through `reasonPartsOf`. */
  reasonParts: string | null;
}

/** `run_steps`. Writes are made inside the transaction of `writeStepsRun`. */
export class SqliteRunStepRepository {
  constructor(private db: SqliteDatabase) {}

  list(runId: number): StepRow[] {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM run_steps WHERE run_id = ? ORDER BY id`).all(runId) as Stored<StepRow>[]).map(toRow);
  }

  /** The rows of several runs with the conversation of each, in one query. */
  listWaiting(runIds: readonly number[]): WaitingStepRow[] {
    return (this.db.prepare(`
      SELECT ${COLUMNS.split(',').map((column) => `s.${column.trim()}`).join(', ')}, s.started_at AS startedAt,
        s.session_id AS sessionId, c.number AS sessionNumber, s.reason_parts AS reasonParts
      FROM run_steps s LEFT JOIN sessions c ON c.id = s.session_id
      WHERE s.run_id IN (SELECT value FROM json_each(?)) ORDER BY s.id
    `).all(JSON.stringify(runIds)) as Stored<WaitingStepRow>[]).map(toRow);
  }

  /** The rows of the run whose partner is not known to have stopped. */
  stopPending(runId: number): number[] {
    return (this.db.prepare('SELECT id FROM run_steps WHERE run_id = ? AND stop_pending = 1 ORDER BY id').all(runId) as Array<{ id: number }>)
      .map((row) => row.id);
  }

  setStopPending(id: number, pending: boolean): void {
    this.db.prepare('UPDATE run_steps SET stop_pending = ? WHERE id = ?').run(pending ? 1 : 0, id);
  }

  get(id: number): StepRow | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM run_steps WHERE id = ?`).get(id) as Stored<StepRow> | undefined;
    return row ? toRow(row) : null;
  }

  insert(row: NewStepRow): number {
    const made = this.db.prepare(`
      INSERT INTO run_steps (run_id, step_id, attempt, lane, state, profile, reason, reason_parts, comment, caused_by, started_at, ended_at)
      VALUES (@runId, @stepId, @attempt, @lane, @state, @profile, @reason, @reasonParts, @comment, @causedBy, datetime('now'),
        CASE WHEN @state = 'running' THEN NULL ELSE datetime('now') END)
    `).run({ ...row, reasonParts: row.reason === null ? null : JSON.stringify([hubPart(row.reason)]) });
    return Number(made.lastInsertRowid);
  }

  update(id: number, change: StepRowChange): void {
    const changed = CHANGE_COLUMNS.filter(([field]) => change[field] !== undefined);
    const sets: string[] = changed.map(([, column]) => `${column} = ?`);
    const values: unknown[] = changed.map(([field]) => stored(change[field]));
    if (change.reason !== undefined) {
      const reason = renderReason(change.reason);
      sets.push('reason = ?', 'reason_parts = ?');
      values.push(reason, reason === null ? null : JSON.stringify(change.reason));
    }
    if (change.ended) sets.push("ended_at = datetime('now')");
    // Nothing is sent for a row that no longer runs.
    if (change.state !== undefined && change.state !== 'running') sets.push('command_text = NULL');
    this.db.prepare(`UPDATE run_steps SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  }

  /** The reason of the row in its parts. */
  reasonParts(id: number): ReasonPart[] {
    const row = this.db.prepare('SELECT reason, reason_parts AS parts FROM run_steps WHERE id = ?').get(id) as
      { reason: string | null; parts: string | null };
    return reasonPartsOf(row.reason, row.parts);
  }

  /** The answer to `questionId` was handed over; one given to a later question stays on record. */
  markDelivered(id: number, questionId: string): void {
    this.db.prepare('UPDATE run_steps SET delivering_answer = NULL WHERE id = ? AND answered_question_id = ?').run(id, questionId);
  }
}
