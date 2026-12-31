import { runReplacedSql } from '../../../shared/db/currentRun';
import type { SqliteDatabase } from '../../../shared/db/Database';
import type { TreeState } from '../../git/readTreeState';
import type { Unreadable } from '../../../shared/readEach';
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

/** `runs.read_only_baseline`: the worktree the read-only steps of a run are compared with. */
export interface ReadOnlyBaseline {
  serverName: string;
  cwd: string;
  state: TreeState;
  /** The rows that found it changed: kept until a person approves one of them. */
  flagged: number[];
}

/** A run something of which may wait for a person. */
export interface WaitingRun {
  runId: number;
  taskId: number;
  projectId: number | null;
  questions: StepQuestion[];
}

/** A run in one of these goes on; any other has finished or was stopped. */
const ACTIVE_STATUSES: readonly TaskStatus[] = ['open', 'running', 'waiting_input', 'phase_review'];

/** A run `r` of the thread `t` that may have something for a person; its parameters are the active statuses. */
const waitsForPerson = (marks: string): string => `r.engine = 'steps' AND r.status IN (${marks}) AND t.archived_at IS NULL
  AND NOT ${runReplacedSql('r.id')} AND (r.pending_questions IS NOT NULL OR r.current_phase = 'snapshot_mismatch'
  OR EXISTS (SELECT 1 FROM run_steps s WHERE s.run_id = r.id AND s.state = 'confirm'))`;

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

  /**
   * The runs a restart of the hub has something to take up in: those going on that have asked for steps or were made with
   * a snapshot and have asked for none yet, and those with a called-off row whose conversation may still be at work.
   */
  recoverable(): RunRef[] {
    const marks = ACTIVE_STATUSES.map(() => '?').join(', ');
    return this.db.prepare(`SELECT r.task_id AS taskId, r.id AS runId FROM runs r WHERE r.engine = 'steps' AND (
        (r.status IN (${marks}) AND (EXISTS (SELECT 1 FROM run_steps s WHERE s.run_id = r.id)
          OR EXISTS (SELECT 1 FROM run_snapshots k WHERE k.run_id = r.id AND k.kind = 'execution')))
        OR EXISTS (SELECT 1 FROM run_steps s WHERE s.run_id = r.id AND (s.stop_pending = 1
          OR (s.state = 'cancelled' AND s.session_id IS NOT NULL)))
      ) ORDER BY r.id`).all(...ACTIVE_STATUSES) as RunRef[];
  }

  /** Whether a workflow run on the server is going on, or has a partner not known to have stopped. */
  atWorkOn(serverName: string): boolean {
    const marks = ACTIVE_STATUSES.map(() => '?').join(', ');
    return this.db.prepare(`SELECT 1 FROM runs r WHERE r.engine = 'steps' AND r.server_name = ? AND (r.status IN (${marks})
      OR EXISTS (SELECT 1 FROM run_steps s WHERE s.run_id = r.id AND s.stop_pending = 1)) LIMIT 1`).get(serverName, ...ACTIVE_STATUSES) !== undefined;
  }

  /** The tasks of a project that have workflow runs. */
  tasksOfProject(projectId: number): number[] {
    return (this.db.prepare("SELECT DISTINCT r.task_id AS id FROM runs r JOIN tasks t ON t.id = r.task_id WHERE t.project_id = ? AND r.engine = 'steps'")
      .all(projectId) as Array<{ id: number }>).map((row) => row.id);
  }

  runsOf(taskId: number): RunRef[] {
    return this.db.prepare("SELECT task_id AS taskId, id AS runId FROM runs WHERE task_id = ? AND engine = 'steps' ORDER BY id").all(taskId) as RunRef[];
  }

  sessionNumberOfRow(stepRowId: number): number | null {
    const row = this.db.prepare('SELECT c.number FROM run_steps s JOIN sessions c ON c.id = s.session_id WHERE s.id = ?')
      .get(stepRowId) as { number: number } | undefined;
    return row ? row.number : null;
  }

  /** The called-off rows of a task's runs, and any whose partner is not known to have stopped, with their conversations. */
  calledOffRows(taskId: number): Array<{ rowId: number; stepId: string; sessionNumber: number | null; pending: number }> {
    return this.db.prepare(`
      SELECT s.id AS rowId, s.step_id AS stepId, c.number AS sessionNumber, s.stop_pending AS pending
      FROM run_steps s JOIN runs r ON r.id = s.run_id LEFT JOIN sessions c ON c.id = s.session_id
      WHERE r.task_id = ? AND r.engine = 'steps' AND (s.stop_pending = 1 OR (s.state = 'cancelled' AND s.session_id IS NOT NULL))
      ORDER BY s.id
    `).all(taskId) as Array<{ rowId: number; stepId: string; sessionNumber: number | null; pending: number }>;
  }

  /**
   * The runs going on, outside archived threads, that may have something for a person: a row to confirm, a question, or a
   * snapshot that stopped them. One query however many there are. A run whose questions cannot be read is left out.
   */
  waiting(unreadable: Unreadable): WaitingRun[] {
    const marks = ACTIVE_STATUSES.map(() => '?').join(', ');
    const rows = this.db.prepare(`
      SELECT r.id AS runId, r.task_id AS taskId, t.project_id AS projectId, r.pending_questions AS questions
      FROM runs r JOIN tasks t ON t.id = r.task_id
      WHERE ${waitsForPerson(marks)}
      ORDER BY r.id
    `).all(...ACTIVE_STATUSES) as Array<Omit<WaitingRun, 'questions'> & { questions: string | null }>;
    return rows.flatMap((row) => {
      try {
        return [{ ...row, questions: parseQuestions(row.questions) }];
      } catch (err) {
        unreadable(row.runId, err);
        return [];
      }
    });
  }

  /** Whether this run is one of `waiting()`. */
  isWaitingForPerson(run: RunRef): boolean {
    const marks = ACTIVE_STATUSES.map(() => '?').join(', ');
    return this.db.prepare(`SELECT 1 FROM runs r JOIN tasks t ON t.id = r.task_id WHERE r.id = ? AND ${waitsForPerson(marks)}`)
      .get(run.runId, ...ACTIVE_STATUSES) !== undefined;
  }

  /** The run of a row, and the thread and project it is in. Null for a row that is gone. */
  placeOfRow(stepRowId: number): Omit<WaitingRun, 'questions'> | null {
    return (this.db.prepare(`
      SELECT r.id AS runId, r.task_id AS taskId, t.project_id AS projectId
      FROM run_steps s JOIN runs r ON r.id = s.run_id JOIN tasks t ON t.id = r.task_id WHERE s.id = ?
    `).get(stepRowId) as Omit<WaitingRun, 'questions'> | undefined) ?? null;
  }

  status(run: RunRef): TaskStatus | null {
    const row = this.db.prepare('SELECT status FROM runs WHERE id = ?').get(run.runId) as { status: TaskStatus } | undefined;
    return row ? row.status : null;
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

  readOnlyBaseline(run: RunRef): ReadOnlyBaseline | null {
    const { baseline } = this.db.prepare('SELECT read_only_baseline AS baseline FROM runs WHERE id = ?')
      .get(run.runId) as { baseline: string | null };
    return baseline === null ? null : JSON.parse(baseline) as ReadOnlyBaseline;
  }

  /** Null: the next read-only step takes the worktree anew. */
  setReadOnlyBaseline(run: RunRef, baseline: ReadOnlyBaseline | null): void {
    writeStepsRun(this.db, run, () => this.db.prepare('UPDATE runs SET read_only_baseline = ? WHERE id = ?')
      .run(baseline === null ? null : JSON.stringify(baseline), run.runId));
  }

  questions(run: RunRef): StepQuestion[] {
    const row = this.db.prepare('SELECT pending_questions AS questions FROM runs WHERE id = ?')
      .get(run.runId) as { questions: string | null };
    return parseQuestions(row.questions);
  }

  setQuestions(run: RunRef, questions: StepQuestion[]): void {
    writeStepsRun(this.db, run, () => this.db.prepare('UPDATE runs SET pending_questions = ? WHERE id = ?')
      .run(questions.length === 0 ? null : JSON.stringify(questions), run.runId));
  }

  /** The run's snapshot, or null when there is none that can be read and matches its fingerprint. */
  snapshot(run: RunRef): WorkflowRunSnapshot | null {
    return this.snapshots([run.runId], (runId, err) => {
      console.warn(`[steps] the snapshot of run ${runId} cannot be read: ${err instanceof Error ? err.message : String(err)}`);
    }).get(run.runId) ?? null;
  }

  /** As `snapshot`, of several runs in one query. */
  snapshots(runIds: readonly number[], unreadable: Unreadable): Map<number, WorkflowRunSnapshot | null> {
    const rows = this.db.prepare(`
      SELECT run_id AS runId, content, fingerprint FROM run_snapshots WHERE id IN (
        SELECT MAX(id) FROM run_snapshots WHERE kind = 'execution' AND run_id IN (SELECT value FROM json_each(?)) GROUP BY run_id)
    `).all(JSON.stringify(runIds)) as Array<{ runId: number; content: string; fingerprint: string | null }>;
    return new Map(rows.map(({ runId, content, fingerprint }) => {
      try {
        const snapshot = parseRunSnapshot(content);
        return [runId, hashRunSnapshot(snapshot) === fingerprint ? snapshot : null];
      } catch (err) {
        unreadable(runId, err);
        return [runId, null];
      }
    }));
  }
}

function parseQuestions(stored: string | null): StepQuestion[] {
  if (stored === null) return [];
  const questions = JSON.parse(stored) as unknown;
  if (!Array.isArray(questions)) throw new TypeError('The questions of the run are not a list');
  return questions as StepQuestion[];
}
