import type { SqliteDatabase } from '../../../shared/db/Database';
import type { RunRef } from '../../runs/Run';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { writeStepsRun } from '../../runs/runWrite';
import type { TaskStatus } from '../../tasks/TaskStatus';
import { hashRunSnapshot, parseRunSnapshot } from '../snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';

/** A question a running row waits to have answered, in the form `runs.pending_questions` is read in. */
export interface StepQuestion {
  stepRowId: number;
  questionId: string;
  text: string;
  type: 'text';
}

/** A run in one of these goes on; any other has finished or was stopped. */
const ACTIVE_STATUSES: readonly TaskStatus[] = ['open', 'running', 'waiting_input', 'phase_review'];

/** What a `steps` run holds on its own row and in its snapshot. */
export class SqliteStepsRunStore {
  private runs: SqliteRunRepository;

  constructor(private db: SqliteDatabase) {
    this.runs = new SqliteRunRepository(db);
  }

  refOf(runId: number): RunRef {
    const row = this.db.prepare('SELECT task_id AS taskId FROM runs WHERE id = ?').get(runId) as { taskId: number } | undefined;
    if (!row) throw new Error(`Run ${runId} is gone`);
    return { taskId: row.taskId, runId };
  }

  /** Whether the run may still be moved on: not finished, not stopped, and no later run has taken its place. */
  isActive(run: RunRef): boolean {
    const row = this.db.prepare('SELECT status FROM runs WHERE id = ?').get(run.runId) as { status: TaskStatus } | undefined;
    return row !== undefined && ACTIVE_STATUSES.includes(row.status) && !this.runs.isReplaced(run);
  }

  /** Also records that the run has begun: a run that only ever waits for a person is never `running`. */
  setStatus(run: RunRef, status: TaskStatus): void {
    writeStepsRun(this.db, run, () => this.db.prepare(
      "UPDATE runs SET status = ?, started_at = COALESCE(started_at, datetime('now')) WHERE id = ?",
    ).run(status, run.runId));
  }

  /** Why the run cannot be moved on, or null. Kept in `current_phase`, which a `steps` run uses for nothing else. */
  setHold(run: RunRef, reason: 'snapshot_mismatch' | null): void {
    writeStepsRun(this.db, run, () => this.db.prepare('UPDATE runs SET current_phase = ? WHERE id = ?').run(reason, run.runId));
  }

  questions(run: RunRef): StepQuestion[] {
    const row = this.db.prepare('SELECT pending_questions AS questions FROM runs WHERE id = ?')
      .get(run.runId) as { questions: string | null };
    return row.questions === null ? [] : JSON.parse(row.questions) as StepQuestion[];
  }

  setQuestions(run: RunRef, questions: StepQuestion[]): void {
    writeStepsRun(this.db, run, () => this.db.prepare('UPDATE runs SET pending_questions = ? WHERE id = ?')
      .run(questions.length === 0 ? null : JSON.stringify(questions), run.runId));
  }

  /** The run's snapshot, or null when there is none that can be read and matches its fingerprint. */
  snapshot(run: RunRef): WorkflowRunSnapshot | null {
    const row = this.db.prepare(
      "SELECT content, fingerprint FROM run_snapshots WHERE run_id = ? AND kind = 'execution' ORDER BY id DESC LIMIT 1",
    ).get(run.runId) as { content: string; fingerprint: string | null } | undefined;
    if (!row) return null;
    try {
      const snapshot = parseRunSnapshot(row.content);
      return hashRunSnapshot(snapshot) === row.fingerprint ? snapshot : null;
    } catch (err) {
      console.warn(`[steps] the snapshot of run ${run.runId} cannot be read: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }
}
