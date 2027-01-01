import type { SqliteDatabase } from '../../../shared/db/Database';
import type { PushCheckState, StepRow, StepState } from './StepRow';

const COLUMNS = `id, run_id AS runId, step_id AS stepId, attempt, lane, state, profile, reason, summary, choice, comment,
  caused_by AS causedBy, ended_at AS endedAt, answered_question_id AS answeredQuestionId,
  decision_answer_id AS decisionAnswerId, push_check AS pushCheck, push_told AS pushTold`;

type Stored<R extends StepRow> = Omit<R, 'pushTold'> & { pushTold: number };

const toRow = <R extends StepRow>(row: Stored<R>): R => ({ ...row, pushTold: row.pushTold === 1 }) as R;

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
  reason?: string | null;
  summary?: string | null;
  choice?: string;
  answeredQuestionId?: string;
  decisionAnswerId?: string;
  /** The question and answer being handed over (JSON); cleared by `markDelivered`. Says so only while the row is `running`: one that was given up or stopped keeps it for a person to read. */
  deliveringAnswer?: string;
  pushCheck?: PushCheckState | null;
  pushTold?: 1;
  /** Whether the reason holds what an agent wrote; kept as it is where not given. */
  reasonByAgent?: 0 | 1;
  /** Marks now as the time the partner's result arrived. */
  ended?: true;
}

const CHANGE_COLUMNS = [
  ['state', 'state'], ['reason', 'reason'], ['summary', 'summary'], ['choice', 'choice'],
  ['answeredQuestionId', 'answered_question_id'], ['deliveringAnswer', 'delivering_answer'],
  ['decisionAnswerId', 'decision_answer_id'], ['pushCheck', 'push_check'], ['pushTold', 'push_told'],
  ['reasonByAgent', 'reason_by_agent'],
] as const;

/** A row with what a person who is asked about it is shown. */
export interface WaitingStepRow extends StepRow {
  startedAt: string;
  sessionId: number | null;
  /** The W-number of the conversation. */
  sessionNumber: number | null;
  /** 0: the hub's words alone. Null for a row written before this was kept. */
  reasonByAgent: number | null;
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
        s.session_id AS sessionId, c.number AS sessionNumber, s.reason_by_agent AS reasonByAgent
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
      INSERT INTO run_steps (run_id, step_id, attempt, lane, state, profile, reason, reason_by_agent, comment, caused_by, started_at, ended_at)
      VALUES (@runId, @stepId, @attempt, @lane, @state, @profile, @reason, 0, @comment, @causedBy, datetime('now'),
        CASE WHEN @state = 'running' THEN NULL ELSE datetime('now') END)
    `).run(row);
    return Number(made.lastInsertRowid);
  }

  update(id: number, change: StepRowChange): void {
    const changed = CHANGE_COLUMNS.filter(([field]) => change[field] !== undefined);
    const sets: string[] = changed.map(([, column]) => `${column} = ?`);
    if (change.ended) sets.push("ended_at = datetime('now')");
    // Nothing is sent for a row that no longer runs.
    if (change.state !== undefined && change.state !== 'running') sets.push('command_text = NULL');
    this.db.prepare(`UPDATE run_steps SET ${sets.join(', ')} WHERE id = ?`).run(...changed.map(([field]) => change[field]), id);
  }

  /** Whether the reason of the row may hold what an agent wrote: not known is taken to be so. */
  reasonMayBeAgents(id: number): boolean {
    return this.db.prepare('SELECT 1 FROM run_steps WHERE id = ? AND reason IS NOT NULL AND reason_by_agent IS NOT 0').get(id) !== undefined;
  }

  /** The answer to `questionId` was handed over; one given to a later question stays on record. */
  markDelivered(id: number, questionId: string): void {
    this.db.prepare('UPDATE run_steps SET delivering_answer = NULL WHERE id = ? AND answered_question_id = ?').run(id, questionId);
  }
}
