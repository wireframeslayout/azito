import type { SqliteDatabase } from '../../../shared/db/Database';
import type { StepRow, StepState } from './StepRow';

const COLUMNS = `id, run_id AS runId, step_id AS stepId, attempt, lane, state, profile, reason, summary, comment,
  caused_by AS causedBy, ended_at AS endedAt`;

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
  /** Marks now as the time the partner returned. */
  ended?: true;
}

const CHANGE_COLUMNS = ['state', 'reason', 'summary'] as const;

/** `run_steps`. Writes are made inside the transaction of `writeStepsRun`. */
export class SqliteRunStepRepository {
  constructor(private db: SqliteDatabase) {}

  list(runId: number): StepRow[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM run_steps WHERE run_id = ? ORDER BY id`).all(runId) as StepRow[];
  }

  get(id: number): StepRow | null {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM run_steps WHERE id = ?`).get(id) as StepRow | undefined) ?? null;
  }

  insert(row: NewStepRow): number {
    const made = this.db.prepare(`
      INSERT INTO run_steps (run_id, step_id, attempt, lane, state, profile, reason, comment, caused_by, started_at, ended_at)
      VALUES (@runId, @stepId, @attempt, @lane, @state, @profile, @reason, @comment, @causedBy, datetime('now'),
        CASE WHEN @state = 'running' THEN NULL ELSE datetime('now') END)
    `).run(row);
    return Number(made.lastInsertRowid);
  }

  update(id: number, change: StepRowChange): void {
    const columns = CHANGE_COLUMNS.filter((column) => change[column] !== undefined);
    const sets: string[] = columns.map((column) => `${column} = ?`);
    if (change.ended) sets.push("ended_at = datetime('now')");
    this.db.prepare(`UPDATE run_steps SET ${sets.join(', ')} WHERE id = ?`).run(...columns.map((column) => change[column]), id);
  }
}
