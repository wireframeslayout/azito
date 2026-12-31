import type { SqliteDatabase } from '../../../shared/db/Database';
import type { RunRef } from '../../runs/Run';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import type { ThreadGate } from '../../threads/ThreadGate';
import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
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

  /** Whether the step still asks for its items to be carried out. */
  wanted(rowId: number): boolean {
    if (this.closed || this.calledOff.has(rowId)) return false;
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
