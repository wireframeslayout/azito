import type { SqliteDatabase } from '../../../shared/db/Database';

export type RunItemState = 'waiting' | 'running' | 'merging' | 'confirm' | 'done' | 'skipped';

/** One sub-thread a `threads` step carries out (`run_items`). */
export interface RunItem {
  id: number;
  /** The row of the parent's step. */
  runStepId: number;
  seq: number;
  threadId: number;
  /** The sub-threads that have to be done, or skipped, first. */
  after: number[];
  state: RunItemState;
  /** Why it waits, or waits for a person. */
  reason: string | null;
  /** The answer a person last decided it with. */
  decisionAnswerId: string | null;
  /** Set once the step has let go of the sub-thread. */
  endedAt: string | null;
  createdAt: string;
}

/** One run asked for an item (`run_item_attempts`). Written before the run is made. */
export interface RunAttempt {
  id: number;
  itemId: number;
  number: number;
  startRequestId: string;
  childRunId: number | null;
  /** The commit a new work branch starts from; null for a run that goes on in the worktree of the attempt before. */
  baseCommit: string | null;
  endedAt: string | null;
}

export type NewRunItem = Pick<RunItem, 'seq' | 'threadId' | 'after'> & { fingerprint: string };

const ITEM_COLUMNS = `id, run_step_id AS runStepId, seq, thread_id AS threadId, after_json AS afterJson, state, reason,
  decision_answer_id AS decisionAnswerId, ended_at AS endedAt, created_at AS createdAt`;
const ATTEMPT_COLUMNS = `id, item_id AS itemId, number, start_request_id AS startRequestId, child_run_id AS childRunId,
  base_commit AS baseCommit, ended_at AS endedAt`;

type ItemRow = Omit<RunItem, 'after'> & { afterJson: string };

const toItem = ({ afterJson, ...item }: ItemRow): RunItem => ({ ...item, after: JSON.parse(afterJson) as number[] });

export class SqliteRunItemRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** Whether one of the threads is in an item no step has let go of. */
  anyOwned(threadIds: readonly number[]): boolean {
    return this.db.prepare('SELECT 1 FROM run_items WHERE ended_at IS NULL AND thread_id IN (SELECT value FROM json_each(?)) LIMIT 1')
      .get(JSON.stringify(threadIds)) !== undefined;
  }

  create(runStepId: number, items: readonly NewRunItem[]): void {
    const insert = this.db.prepare(
      "INSERT INTO run_items (run_step_id, seq, thread_id, after_json, fingerprint, state) VALUES (?, ?, ?, ?, ?, 'waiting')",
    );
    for (const item of items) insert.run(runStepId, item.seq, item.threadId, JSON.stringify(item.after), item.fingerprint);
  }

  /** The items of a step's row, in the order they are started in. */
  list(runStepId: number): RunItem[] {
    return (this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM run_items WHERE run_step_id = ? ORDER BY seq`).all(runStepId) as ItemRow[]).map(toItem);
  }

  get(id: number): RunItem | null {
    const row = this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM run_items WHERE id = ?`).get(id) as ItemRow | undefined;
    return row ? toItem(row) : null;
  }

  setState(id: number, state: RunItemState, reason: string | null): void {
    this.db.prepare('UPDATE run_items SET state = ?, reason = ? WHERE id = ?').run(state, reason, id);
  }

  setAnswer(id: number, answerId: string): void {
    this.db.prepare('UPDATE run_items SET decision_answer_id = ? WHERE id = ?').run(answerId, id);
  }

  /** The step lets go of its sub-threads. */
  endAll(runStepId: number): void {
    this.db.prepare("UPDATE run_items SET ended_at = datetime('now') WHERE run_step_id = ? AND ended_at IS NULL").run(runStepId);
  }

  /** Whether an attempt of the step, in this run, has taken an item in. */
  hasDone(runId: number, stepId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM run_items i JOIN run_steps s ON s.id = i.run_step_id
      WHERE s.run_id = ? AND s.step_id = ? AND i.state = 'done' LIMIT 1`).get(runId, stepId) !== undefined;
  }

  /**
   * The rows with something left to do: sub-threads still held, a step that has let go of them and has not ended, or one
   * called off that is not known to have stopped.
   */
  openRows(): number[] {
    return (this.db.prepare(`SELECT DISTINCT i.run_step_id AS id FROM run_items i JOIN run_steps s ON s.id = i.run_step_id
      WHERE i.ended_at IS NULL OR s.state = 'running' OR s.stop_pending = 1 ORDER BY i.run_step_id`).all() as Array<{ id: number }>)
      .map((row) => row.id);
  }

  rowsOfChildRun(childRunId: number): number[] {
    return (this.db.prepare(`SELECT DISTINCT i.run_step_id AS id FROM run_item_attempts a JOIN run_items i ON i.id = a.item_id
      WHERE a.child_run_id = ? AND i.ended_at IS NULL`).all(childRunId) as Array<{ id: number }>).map((row) => row.id);
  }

  attempts(itemId: number): RunAttempt[] {
    return this.db.prepare(`SELECT ${ATTEMPT_COLUMNS} FROM run_item_attempts WHERE item_id = ? ORDER BY number`).all(itemId) as RunAttempt[];
  }

  latestAttempt(itemId: number): RunAttempt | null {
    return this.attempts(itemId).at(-1) ?? null;
  }

  insertAttempt(itemId: number, made: { startRequestId: string; baseCommit: string | null }): RunAttempt {
    const number = (this.latestAttempt(itemId)?.number ?? 0) + 1;
    this.db.prepare("INSERT INTO run_item_attempts (item_id, number, kind, start_request_id, base_commit) VALUES (?, ?, 'work', ?, ?)")
      .run(itemId, number, made.startRequestId, made.baseCommit);
    return this.latestAttempt(itemId)!;
  }

  /** Only for a reservation no run was made of. */
  deleteAttempt(id: number): void {
    this.db.prepare('DELETE FROM run_item_attempts WHERE id = ? AND child_run_id IS NULL').run(id);
  }

  linkAttempt(id: number, childRunId: number): void {
    this.db.prepare('UPDATE run_item_attempts SET child_run_id = ? WHERE id = ?').run(childRunId, id);
  }

  setStopPending(id: number, pending: boolean): void {
    this.db.prepare('UPDATE run_item_attempts SET stop_pending = ? WHERE id = ?').run(pending ? 1 : 0, id);
  }

  setMerged(id: number, commit: string): void {
    this.db.prepare('UPDATE run_item_attempts SET merged_commit = ? WHERE id = ?').run(commit, id);
  }

  endAttempt(id: number): void {
    this.db.prepare("UPDATE run_item_attempts SET ended_at = datetime('now') WHERE id = ? AND ended_at IS NULL").run(id);
  }
}
