import { hubPart } from '../steps/reasonParts';
import type { BatchStepReason } from '@azito/shared';
import type { SqliteDatabase } from '../../../shared/db/Database';
import type { RunRef } from '../../runs/Run';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { writeStepsRun } from '../../runs/runWrite';
import type { ThreadGate } from '../../threads/ThreadGate';
import type { SnapshotItemResume, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { SqliteRunStepRepository } from '../steps/SqliteRunStepRepository';
import { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import type { StepRow } from '../steps/StepRow';
import { SqliteRunItemRepository } from './SqliteRunItemRepository';

/** The parent of a step's items, as it stands. */
export interface BatchParent {
  run: RunRef;
  row: StepRow;
  /** Null when it cannot be trusted any more: nothing is started then. */
  snapshot: WorkflowRunSnapshot | null;
}

/** What the parts of the coordinator read and write, and whether a step's items may still be moved on. */
export class BatchState {
  readonly items: SqliteRunItemRepository;
  readonly runs: SqliteRunRepository;
  readonly store: SqliteStepsRunStore;
  private readonly rows: SqliteRunStepRepository;
  /** Rows that have been called off: nothing is started for them again. */
  private readonly calledOff = new Set<number>();
  private closed = false;

  constructor(
    readonly db: SqliteDatabase,
    private readonly gate: Pick<ThreadGate, 'withKeyLock' | 'isClosing'>,
    private readonly changed: (run: RunRef) => void,
  ) {
    this.items = new SqliteRunItemRepository(db);
    this.runs = new SqliteRunRepository(db);
    this.store = new SqliteStepsRunStore(db);
    this.rows = new SqliteRunStepRepository(db);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  close(): void {
    this.closed = true;
  }

  callOff(rowId: number): void {
    this.calledOff.add(rowId);
  }

  parent(rowId: number): BatchParent | null {
    const row = this.rows.get(rowId);
    if (!row) return null;
    const run = this.store.refOf(row.runId);
    return { run, row, snapshot: this.store.snapshot(run) };
  }

  /**
   * What was shown of the sub-thread's work from before. It holds for the first try of the step only: a later one finds
   * what the first has made of it.
   */
  resumeOf({ row, snapshot }: BatchParent, threadId: number): SnapshotItemResume | undefined {
    return row.attempt === 1 ? snapshot?.batch?.items.find((item) => item.threadId === threadId)?.resume : undefined;
  }

  /** The commit the batch left the parent's branch at; null before it was first looked at. */
  knownHead(rowId: number): string | null {
    const row = this.db.prepare('SELECT batch_head AS head FROM run_steps WHERE id = ?').get(rowId) as { head: string | null } | undefined;
    return row?.head ?? null;
  }

  /** Written in the transaction of what moved the branch, or of the answer that accepts where it is. */
  setKnownHead(rowId: number, head: string): void {
    const { run } = this.parent(rowId)!;
    writeStepsRun(this.db, run, () => this.db.prepare('UPDATE run_steps SET batch_head = ? WHERE id = ?').run(head, rowId));
  }

  /**
   * Where the run's own steps have left the parent's branch, as far as that can be followed from what was shown; null when
   * no step of the run has been followed. Kept in `batch_head` of the steps' rows.
   */
  runHead(runId: number): string | null {
    const row = this.db.prepare('SELECT batch_head AS head FROM run_steps WHERE run_id = ? AND batch_head IS NOT NULL ORDER BY id DESC LIMIT 1')
      .get(runId) as { head: string } | undefined;
    return row?.head ?? null;
  }

  /** A person asked for the whole batch to be stopped, which a restart of the hub must not forget. */
  stopRequested(rowId: number): boolean {
    return this.db.prepare('SELECT 1 FROM run_steps WHERE id = ? AND stop_requested = 1').get(rowId) !== undefined;
  }

  /** Written in the transaction of the answer that asks for it. */
  requestStop(rowId: number): void {
    const { run } = this.parent(rowId)!;
    writeStepsRun(this.db, run, () => this.db.prepare('UPDATE run_steps SET stop_requested = 1 WHERE id = ?').run(rowId));
  }

  /** Whether the row's run is over, with the row called off and not all of it known to have stopped. */
  stopPending(rowId: number): boolean {
    const parent = this.parent(rowId);
    return parent !== null && parent.row.state === 'cancelled' && !this.store.isActive(parent.run)
      && this.rows.stopPending(parent.run.runId).includes(rowId);
  }

  /** Says on the step's row which sub-threads are waited for to stop, beside what else the row says. */
  async setWaitingToStop(rowId: number, waitedFor: ReadonlyArray<{ threadId: number; why?: string }>): Promise<void> {
    const named = waitedFor.map(({ threadId, why }) => (why === undefined ? `#${threadId}` : `#${threadId} (${why})`));
    const waiting: BatchStepReason[] = named.length === 0 ? [] : [`waiting_to_stop: ${named.join(', ')}`];
    // The row of a batch's step holds the hub's words alone.
    const said = (reason: string | null): string[] => (
      [...(reason?.split('; ') ?? []).filter((part) => !part.startsWith('waiting_to_stop: ')), ...waiting]
    );
    const current = this.parent(rowId)?.row;
    if (!current || said(current.reason).join('; ') === (current.reason ?? '')) return;
    await this.write(rowId, () => {
      const { run, row } = this.parent(rowId)!;
      writeStepsRun(this.db, run, () => this.rows.update(rowId, { reason: said(row.reason).map(hubPart) }));
    });
  }

  /** Tells the screens that what they show of the step's run may be different. */
  announce(rowId: number): void {
    const parent = this.parent(rowId);
    if (parent) this.changed(parent.run);
  }

  /** Whether the step still asks for its items to be carried out. */
  wanted(rowId: number): boolean {
    if (this.closed || this.calledOff.has(rowId) || this.stopRequested(rowId)) return false;
    const parent = this.parent(rowId);
    return parent !== null && parent.snapshot !== null && parent.row.state === 'running'
      && this.store.isActive(parent.run) && !this.gate.isClosing(parent.run.taskId);
  }

  /**
   * Writes about the step's items in one transaction, under the lock the parent shares with its sub-threads. Only rows are
   * written there: nothing of a sub-thread is waited for. Undefined when the hub is stopping and nothing was written.
   */
  async write<T>(rowId: number, work: () => T): Promise<T | undefined> {
    const parent = this.parent(rowId);
    if (!parent) return undefined;
    return this.gate.withKeyLock(String(parent.run.taskId), () => {
      if (this.closed) return undefined;
      const result = this.db.transaction(work)();
      this.changed(parent.run);
      return result;
    });
  }
}
