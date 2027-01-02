import { randomUUID } from 'crypto';
import type { BatchItemReason } from '@azito/shared';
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
  reason: BatchItemReason | null;
  /** Where the parent's branch was found, when it was not where the batch had left it. */
  seenHead: string | null;
  /** What it was to be carried out with; of a carried item, what it was done with. */
  fingerprint: string;
  /** The item of a batch before whose work is taken over, not done again. */
  carriedFrom: number | null;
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
  /** `fix`: the run that resolves what the merge of the attempt before conflicted on. */
  kind: 'work' | 'fix';
  startRequestId: string;
  childRunId: number | null;
  /** The commit a new work branch starts from; null for a run that goes on in the worktree of the attempt before. */
  baseCommit: string | null;
  /** The parent's head and the sub-thread's commit of the merge last asked of git. */
  mergeInto: string | null;
  mergeFrom: string | null;
  mergedCommit: string | null;
  conflictFiles: string[];
  /** A person asked for the merge again. */
  remergeAsked: boolean;
  /** A person asked for the fix to be made again, once they had moved what stood in its way. */
  fixAgain: boolean;
  endedAt: string | null;
}

export type NewRunItem = Pick<RunItem, 'seq' | 'threadId' | 'after' | 'state' | 'reason' | 'fingerprint' | 'carriedFrom'>;

/** An item of one of the batches of a parent thread, with the run and the worktree its batch worked in. */
export type ParentItem = RunItem & { runId: number; worktreePath: string | null };

const ITEM_COLUMNS = `id, run_step_id AS runStepId, seq, thread_id AS threadId, after_json AS afterJson, state, reason,
  seen_head AS seenHead, decision_answer_id AS decisionAnswerId, ended_at AS endedAt, created_at AS createdAt, fingerprint,
  carried_from AS carriedFrom`;
const ATTEMPT_COLUMNS = `id, item_id AS itemId, number, kind, start_request_id AS startRequestId, child_run_id AS childRunId,
  base_commit AS baseCommit, merge_into AS mergeInto, merge_from AS mergeFrom, merged_commit AS mergedCommit,
  conflict_files AS conflictFiles,
  remerge_asked AS remergeAsked, fix_again AS fixAgain, ended_at AS endedAt`;

type ItemRow = Omit<RunItem, 'after'> & { afterJson: string };
type AttemptRow = Omit<RunAttempt, 'conflictFiles' | 'remergeAsked' | 'fixAgain'> & {
  conflictFiles: string | null; remergeAsked: number; fixAgain: number;
};

const toItem = ({ afterJson, ...item }: ItemRow): RunItem => ({ ...item, after: JSON.parse(afterJson) as number[] });

const toAttempt = ({ conflictFiles, remergeAsked, fixAgain, ...attempt }: AttemptRow): RunAttempt => ({
  ...attempt, conflictFiles: conflictFiles === null ? [] : JSON.parse(conflictFiles) as string[], remergeAsked: remergeAsked === 1, fixAgain: fixAgain === 1,
});

/** The id of the newest item a thread has been in, as a subquery; `threadId` is an SQL expression. */
export function latestItemIdSql(threadId: string): string {
  return `(SELECT MAX(i.id) FROM run_items i WHERE i.thread_id = ${threadId})`;
}

export class SqliteRunItemRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** Whether one of the threads is in an item no step has let go of. */
  anyOwned(threadIds: readonly number[]): boolean {
    return this.db.prepare('SELECT 1 FROM run_items WHERE ended_at IS NULL AND thread_id IN (SELECT value FROM json_each(?)) LIMIT 1')
      .get(JSON.stringify(threadIds)) !== undefined;
  }

  create(runStepId: number, items: readonly NewRunItem[]): void {
    const insert = this.db.prepare(`INSERT INTO run_items (run_step_id, seq, thread_id, after_json, fingerprint, state, reason, carried_from)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const item of items) {
      insert.run(runStepId, item.seq, item.threadId, JSON.stringify(item.after), item.fingerprint, item.state, item.reason, item.carriedFrom);
    }
  }

  /** Every item of the batches the thread has carried out, oldest first. */
  ofParent(taskId: number): ParentItem[] {
    const columns = ITEM_COLUMNS.split(',').map((column) => `i.${column.trim()}`).join(', ');
    return (this.db.prepare(`SELECT ${columns}, r.id AS runId, r.worktree_path AS worktreePath
      FROM run_items i JOIN run_steps s ON s.id = i.run_step_id JOIN runs r ON r.id = s.run_id
      WHERE r.task_id = ? ORDER BY i.id`).all(taskId) as Array<ItemRow & { runId: number; worktreePath: string | null }>)
      .map(({ runId, worktreePath, ...row }) => ({ ...toItem(row), runId, worktreePath }));
  }

  /** The item whose attempts did the work of this one: the first of those it was carried over from. */
  origin(itemId: number): number {
    let item = this.get(itemId)!;
    while (item.carriedFrom !== null) item = this.get(item.carriedFrom)!;
    return item.id;
  }

  /** Whether a run asked for the item is not known to have stopped. */
  hasStopPending(itemId: number): boolean {
    return this.db.prepare('SELECT 1 FROM run_item_attempts WHERE item_id = ? AND stop_pending = 1 LIMIT 1').get(itemId) !== undefined;
  }

  /** The items of a step's row, in the order they are started in. */
  list(runStepId: number): RunItem[] {
    return (this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM run_items WHERE run_step_id = ? ORDER BY seq`).all(runStepId) as ItemRow[]).map(toItem);
  }

  get(id: number): RunItem | null {
    const row = this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM run_items WHERE id = ?`).get(id) as ItemRow | undefined;
    return row ? toItem(row) : null;
  }

  setState(id: number, state: RunItemState, reason: BatchItemReason | null): void {
    this.db.prepare(`UPDATE run_items SET state = ?, reason = ?,
      skipped_at = CASE WHEN ? = 'skipped' THEN datetime('now') ELSE skipped_at END WHERE id = ?`).run(state, reason, state, id);
  }

  /** A carried item whose work is not there to be carried: it becomes an item of its own, which a person is asked about. */
  demoteCarried(id: number, reason: BatchItemReason, seenHead: string | null): void {
    this.db.prepare("UPDATE run_items SET state = 'confirm', reason = ?, seen_head = ?, carried_from = NULL WHERE id = ?")
      .run(reason, seenHead, id);
  }

  /** The batch has moved the branch from `from`: who was shown it there, and still waits, has now been shown `to`. */
  advanceSeenHead(runStepId: number, from: string, to: string): void {
    this.db.prepare("UPDATE run_items SET seen_head = ? WHERE run_step_id = ? AND state = 'confirm' AND seen_head = ?")
      .run(to, runStepId, from);
  }

  /** What an item is carried out with, when that is not what it was written down with. */
  setFingerprint(id: number, fingerprint: string): void {
    this.db.prepare('UPDATE run_items SET fingerprint = ? WHERE id = ?').run(fingerprint, id);
  }

  setAnswer(id: number, answerId: string): void {
    this.db.prepare('UPDATE run_items SET decision_answer_id = ? WHERE id = ?').run(answerId, id);
  }

  setAfter(id: number, after: readonly number[]): void {
    this.db.prepare('UPDATE run_items SET after_json = ? WHERE id = ?').run(JSON.stringify(after), id);
  }

  setSeenHead(id: number, head: string | null): void {
    this.db.prepare('UPDATE run_items SET seen_head = ? WHERE id = ?').run(head, id);
  }

  /** The step lets go of its sub-threads: only once all their runs are seen to have stopped, so no mark of one stays. */
  endAll(runStepId: number): void {
    this.db.prepare(`UPDATE run_item_attempts SET stop_pending = 0
      WHERE item_id IN (SELECT id FROM run_items WHERE run_step_id = ?)`).run(runStepId);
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
    return (this.db.prepare(`SELECT ${ATTEMPT_COLUMNS} FROM run_item_attempts WHERE item_id = ? ORDER BY number`).all(itemId) as AttemptRow[])
      .map(toAttempt);
  }

  latestAttempt(itemId: number): RunAttempt | null {
    return this.attempts(itemId).at(-1) ?? null;
  }

  insertAttempt(itemId: number, made: Pick<RunAttempt, 'kind' | 'startRequestId' | 'baseCommit'>): RunAttempt {
    const number = (this.latestAttempt(itemId)?.number ?? 0) + 1;
    this.db.prepare('INSERT INTO run_item_attempts (item_id, number, kind, start_request_id, base_commit) VALUES (?, ?, ?, ?, ?)')
      .run(itemId, number, made.kind, made.startRequestId, made.baseCommit);
    return this.latestAttempt(itemId)!;
  }

  /** The run of a batch before, written as an ended attempt of the item: it can be merged, or gone on from. */
  insertEarlierRun(itemId: number, childRunId: number): void {
    const attempt = this.insertAttempt(itemId, { kind: 'work', startRequestId: randomUUID(), baseCommit: null });
    this.linkAttempt(attempt.id, childRunId);
    this.endAttempt(attempt.id);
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

  setMergeRefs(id: number, into: string | null, from: string | null): void {
    this.db.prepare('UPDATE run_item_attempts SET merge_into = ?, merge_from = ? WHERE id = ?').run(into, from, id);
  }

  setConflictFiles(id: number, files: readonly string[]): void {
    this.db.prepare('UPDATE run_item_attempts SET conflict_files = ? WHERE id = ?').run(JSON.stringify(files), id);
  }

  setRemergeAsked(id: number): void {
    this.db.prepare('UPDATE run_item_attempts SET remerge_asked = 1 WHERE id = ?').run(id);
  }

  setFixAgain(id: number): void {
    this.db.prepare('UPDATE run_item_attempts SET fix_again = 1 WHERE id = ?').run(id);
  }

  setMerged(id: number, commit: string): void {
    this.db.prepare("UPDATE run_item_attempts SET merged_commit = ?, merged_at = datetime('now') WHERE id = ?").run(commit, id);
  }

  endAttempt(id: number): void {
    this.db.prepare("UPDATE run_item_attempts SET ended_at = datetime('now') WHERE id = ? AND ended_at IS NULL").run(id);
  }
}
