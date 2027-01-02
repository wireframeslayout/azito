import type { FileList } from '@azito/contract';
import { leftOfWorktree, namesInReason } from '../steps/stepFiles';
import type { SqliteDatabase } from '../../../shared/db/Database';
import type { BatchItemReason, BatchStepReason } from '@azito/shared';
import { redactGitUrlCredentials } from '../../git/redactGitUrlCredentials';
import type { RunRef } from '../../runs/Run';
import type { ThreadGate } from '../../threads/ThreadGate';
import { isRunAtWork } from '../start/threadProblems';
import type { WorkflowRunStarter } from '../start/WorkflowRunStarter';
import { StepRequestOutdatedError } from '../steps/errors';
import type { BatchStart } from '../steps/StepRuntime';
import type { StepRunner } from '../steps/StepRunner';
import { applyMerge, fixUsed } from './applyMerge';
import { BatchState, type BatchParent } from './BatchState';
import type { BatchWorkspace, HeldBranch } from './batchWorkspace';
import { childOutcome } from './childOutcome';
import { ChildStops } from './childStops';
import { itemFingerprint } from './childSnapshot';
import { batchResult, isSettledItem, startableItems } from './decideBatch';
import { ItemLauncher } from './ItemLauncher';
import { runPlace } from './mergePlaces';
import type { MergePort, MergeResult, MergeSubject } from './MergePort';
import type { RunTarget } from '../snapshot/RunSnapshotContent';
import type { RunAttempt, RunItem } from './SqliteRunItemRepository';

export interface BatchTiming {
  /** How often the items are looked at again, and how long a refused start waits. */
  retryMs: number;
  /** How long a cancel waits for the sub-threads to have stopped before it answers that they have not. */
  stopAnswerMs: number;
}

export interface RetryPlace {
  continues: boolean;
  /** The worktree the attempt before left; null for a new one. */
  path: string | null;
  uncommittedFiles: number | null;
  /** A folder that is not this item's, where the new worktree would be: a new attempt is refused while it is there. */
  takenPath: string | null;
  /** A branch of an earlier attempt that holds work, which a new worktree's run would be refused for. */
  heldBranch: HeldBranch | null;
}

export const DEFAULT_BATCH_TIMING: BatchTiming = { retryMs: 60_000, stopAnswerMs: 30_000 };

export interface BatchCoordinatorDeps {
  db: SqliteDatabase;
  gate: Pick<ThreadGate, 'withKeyLock' | 'isClosing'>;
  workspace: BatchWorkspace;
  merge: MergePort;
  /** Both are made after the coordinator: the runner asks it through the runtime, the starter is made from the runner. */
  runner: () => Pick<StepRunner, 'onEnd' | 'stop' | 'stopAndSettle' | 'unstopped'>;
  starter: () => Pick<WorkflowRunStarter, 'startFromSnapshot'>;
  changed(run: RunRef): void;
  warn(message: string): void;
  timing: BatchTiming;
}

/** A carried item that is not to be counted as done. */
interface LostItem {
  itemId: number;
  reason: BatchItemReason;
  childRunId: number | null;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const STILL_STOPPING = Symbol('still stopping');

/** Its merge could not be seen to have ended: a git may still commit to the parent. */
const isUnsettled = (item: RunItem): boolean => item.state === 'merging' && item.reason !== null && item.endedAt === null;
const waitedFor = (item: RunItem): { threadId: number; why?: string } => (
  { threadId: item.threadId, ...(isUnsettled(item) && { why: item.reason! }) }
);

/**
 * Carries out the items of the `threads` steps: starts the sub-threads' runs in order, waits for them, takes them in one at
 * a time, and stops them. One pass at a time per step's row; the locks are held for writing rows only.
 */
export class BatchCoordinator {
  readonly state: BatchState;
  private readonly launcher: ItemLauncher;
  private readonly passes = new Map<number, Promise<void>>();
  private readonly again = new Set<number>();
  private readonly childStops: ChildStops;
  private readonly stops = new Map<number, Promise<number[]>>();
  /** What is being stopped again, or was a moment ago: a step's run (`row:`) or an item's runs (`item:`). */
  private readonly restopping = new Set<string>();
  /** Items whose merge was not seen to have ended a moment ago: they wait out the interval. */
  private readonly unsettled = new Set<number>();
  private ticking: NodeJS.Timeout | undefined;

  constructor(private readonly deps: BatchCoordinatorDeps) {
    this.state = new BatchState(deps.db, deps.gate, deps.changed);
    this.childStops = new ChildStops(this.state, deps.runner);
    this.launcher = new ItemLauncher({
      state: this.state, workspace: deps.workspace, starter: deps.starter, retryMs: deps.timing.retryMs,
      schedule: (rowId) => this.schedule(rowId), merge: deps.merge,
    });
  }

  /**
   * Writes the items of a step's row, in the transaction that records the row. Nothing is written when a sub-thread cannot
   * be held: the start of the row then says so, and a person decides.
   */
  record({ stepRowId, batch }: BatchStart): void {
    if (this.heldBack(batch.items.map((item) => item.threadId)) !== null) return;
    const parent = this.state.parent(stepRowId)!;
    this.state.items.create(stepRowId, batch.items.map((item, seq) => {
      const resume = this.state.resumeOf(parent, item.threadId);
      const base = { seq, threadId: item.threadId, after: item.after };
      // Done before and in the parent's branch: it keeps what it was done with, so that a change is seen next time too.
      if (resume?.kind === 'carry') {
        return { ...base, state: 'done', reason: 'carried', fingerprint: resume.fingerprint, carriedFrom: resume.fromItemId };
      }
      return { ...base, state: 'waiting', reason: null, fingerprint: itemFingerprint(parent.snapshot!, item), carriedFrom: null };
    }));
  }

  async start({ stepRowId, runId, taskId, target, batch }: BatchStart): Promise<void> {
    if (this.state.items.list(stepRowId).length === 0) {
      throw new Error(this.heldBack(batch.items.map((item) => item.threadId)) ?? 'The sub-threads of the step were not written down');
    }
    // As the real partners do before they ask anything: the run's worktree is there.
    await this.deps.workspace.head({ taskId, runId }, target);
    await this.keepHead(stepRowId);
    this.resume(stepRowId);
  }

  /** Looks at the step's items, now and from here on every interval. */
  resume(rowId: number): void {
    this.tick();
    this.schedule(rowId);
  }

  /** A run has moved: its batch may go on. Called inside that run's lock, so nothing is done here but to ask for a pass. */
  runChanged(run: RunRef): void {
    for (const rowId of this.state.items.rowsOfChildRun(run.runId)) this.schedule(rowId);
  }

  /**
   * Calls the step off. Nothing more is started; the stop of the sub-threads goes on by itself, and this answers within a
   * bounded time whether all of them have stopped. Calling it again asks about what is left.
   */
  async cancel(rowId: number): Promise<void> {
    this.state.callOff(rowId);
    // A stop that is not seen through is gone on with.
    this.tick();
    let stop = this.stops.get(rowId);
    if (!stop) {
      stop = this.stopRow(rowId).finally(() => this.stops.delete(rowId));
      // Also heard of by nobody once the answer has been given.
      stop.catch((err: unknown) => this.deps.warn(`[batch] step row ${rowId} was not stopped: ${messageOf(err)}`));
      this.stops.set(rowId, stop);
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<typeof STILL_STOPPING>((resolve) => {
      timer = setTimeout(() => resolve(STILL_STOPPING), this.deps.timing.stopAnswerMs);
    });
    const left = await Promise.race([stop, late]);
    clearTimeout(timer);
    if (left === STILL_STOPPING) {
      // The row is left as not stopped; once the stop has come to its end, that is taken back (`pass`).
      void stop.then(() => this.schedule(rowId), () => undefined);
      const open = this.state.items.list(rowId).filter((item) => item.endedAt === null && !isSettledItem(item));
      throw new Error(`still stopping: ${open.map((item) => `#${item.threadId}`).join(', ')}`);
    }
    if (left.length > 0) throw new Error(`sub-threads not seen to have stopped: ${left.map((id) => `#${id}`).join(', ')}`);
  }

  isBusy(rowId: number): boolean {
    return this.passes.has(rowId) || this.stops.has(rowId);
  }

  /**
   * Where a new attempt of the item would work: whether in the worktree of the attempt before, and how many files there
   * are not committed (null when that cannot be read).
   */
  async retryPlace(item: RunItem): Promise<RetryPlace> {
    const previous = await this.launcher.previousPlace(item);
    if (!previous) {
      const { snapshot, run } = this.state.parent(item.runStepId)!;
      const takenPath = snapshot ? await this.deps.workspace.takenPlace(snapshot.target, item.threadId) : null;
      return {
        continues: false, path: null, uncommittedFiles: null, takenPath,
        heldBranch: snapshot ? await this.heldBranchOf(item, run.runId, snapshot.target) : null,
      };
    }
    try {
      const uncommittedFiles = await this.deps.workspace.uncommittedFiles(previous.serverName, previous.path);
      return { continues: true, path: previous.path, uncommittedFiles, takenPath: null, heldBranch: null };
    } catch (err) {
      this.deps.warn(`[batch] the worktree of item ${item.id} could not be read: ${messageOf(err)}`);
      return { continues: true, path: previous.path, uncommittedFiles: null, takenPath: null, heldBranch: null };
    }
  }

  private async heldBranchOf(item: RunItem, parentRunId: number, target: RunTarget): Promise<RetryPlace['heldBranch']> {
    const { branch } = runPlace(this.deps.db, parentRunId);
    if (branch === null) return null;
    try {
      return await this.deps.workspace.heldBranch(target, item.threadId, branch);
    } catch (err) {
      this.deps.warn(`[batch] the branches of item ${item.id} could not be read: ${redactGitUrlCredentials(messageOf(err))}`);
      return null;
    }
  }

  /** Refuses to go on without an item while the parent's folder is in the middle of a merge. */
  async assertSkippable(rowId: number): Promise<void> {
    // A merge of another item is let end first.
    await this.passes.get(rowId);
    const parent = this.state.parent(rowId);
    if (parent && await this.deps.merge.parentInOperation(parent.run.runId)) {
      throw new StepRequestOutdatedError('merge_in_progress', 'The parent\'s folder is in the middle of a git operation: finish it first');
    }
  }

  /** A person has decided about an item of the step. */
  decided(rowId: number, itemId: number): void {
    this.launcher.forget(itemId);
    this.resume(rowId);
  }

  close(): void {
    this.state.close();
    if (this.ticking) clearInterval(this.ticking);
  }

  private tick(): void {
    if (this.state.isClosed) return;
    this.ticking ??= setInterval(() => {
      for (const open of this.state.items.openRows()) this.schedule(open);
    }, this.deps.timing.retryMs).unref();
  }

  private async stopRow(rowId: number): Promise<number[]> {
    // What is being started or merged is let finish: it is then stopped, or taken in.
    await this.passes.get(rowId);
    // A merge the hub went away in is read, and what became of it written down; nothing new is begun.
    const parent = this.state.parent(rowId);
    for (const item of this.state.items.list(rowId)) {
      if (parent && item.state === 'merging' && item.endedAt === null) {
        await this.merge(rowId, item, this.state.items.latestAttempt(item.id)!, parent.run);
      }
    }
    const open = this.state.items.list(rowId).filter((item) => item.endedAt === null);
    const stopped = await Promise.all(open.map(async (item) => (
      // What a git may still commit is not let go of, whatever its run says.
      !isUnsettled(item) && await this.childStops.stop(rowId, item) ? null : item
    )));
    const left = stopped.filter((item) => item !== null);
    await this.state.setWaitingToStop(rowId, left.map(waitedFor));
    if (left.length === 0) await this.state.write(rowId, () => this.state.items.endAll(rowId));
    return left.map((item) => item.threadId);
  }

  /**
   * Stops again, in the background: once at a time for one thing, and no sooner than an interval after a try that did not
   * get it stopped, whatever else asks for a pass meanwhile. A pass never waits for this, as `cancel` waits for the pass.
   */
  private stopAgain(key: string, rowId: number, stop: () => Promise<boolean>): void {
    if (this.restopping.has(key)) return;
    this.restopping.add(key);
    const free = (): void => {
      this.restopping.delete(key);
      this.schedule(rowId);
    };
    void stop()
      .catch((err: unknown) => {
        this.deps.warn(`[batch] ${key} of step row ${rowId} was not stopped: ${messageOf(err)}`);
        return false;
      })
      .then((stopped) => {
        if (stopped) free();
        else setTimeout(free, this.deps.timing.retryMs).unref();
      });
  }

  /**
   * Stops the step's run, where a stop was asked for or has not been seen through: the runner asks `cancel`, and takes the
   * row's mark off once that says all has stopped.
   */
  private stopRun({ run, row }: BatchParent): void {
    this.stopAgain(`row:${row.id}`, row.id, async () => {
      const left = await this.deps.runner().stop(run);
      this.state.announce(row.id);
      return left.length === 0;
    });
  }

  /**
   * The items that wait for runs to be seen to have stopped before anything goes on: what is counted as settled, what is
   * to be asked again, and what has ended and is to be merged. Stops them again, and says so on the step's row.
   */
  private async awaitStopped(rowId: number, items: RunItem[]): Promise<Set<number>> {
    const left = items.filter((item) => this.needsStopped(item) && !this.childStops.isStopped(item));
    await this.state.setWaitingToStop(rowId, [...left, ...items.filter(isUnsettled)].map(waitedFor));
    for (const item of left) this.stopAgain(`item:${item.id}`, rowId, () => this.childStops.stop(rowId, item));
    return new Set(left.map((item) => item.id));
  }

  private needsStopped(item: RunItem): boolean {
    if (isSettledItem(item) || item.state === 'waiting') return true;
    const childRunId = item.state === 'running' ? this.state.items.latestAttempt(item.id)!.childRunId : null;
    return childRunId !== null && childOutcome(this.state, item.threadId, childRunId) === 'done';
  }

  private heldBack(threadIds: number[]): BatchStepReason | null {
    const { n } = this.state.db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE id IN (SELECT value FROM json_each(?))')
      .get(JSON.stringify(threadIds)) as { n: number };
    if (n !== threadIds.length) return 'item_gone: a sub-thread of the batch is not there any more';
    if (this.state.items.anyOwned(threadIds)) return 'owned_by_batch: a sub-thread is carried out by another batch';
    // Started by itself after the batch was shown: it is let finish.
    const busy = threadIds.find((id) => isRunAtWork(this.state.runs.latest(id)));
    return busy === undefined ? null : `item_run_active: #${busy} has a run of its own at work`;
  }

  private schedule(rowId: number): void {
    if (this.state.isClosed) return;
    this.again.add(rowId);
    if (!this.passes.has(rowId)) this.passes.set(rowId, this.drain(rowId));
  }

  private async drain(rowId: number): Promise<void> {
    // Never within the caller's turn: it may hold a lock.
    await Promise.resolve();
    try {
      while (this.again.delete(rowId) && !this.state.isClosed) await this.pass(rowId);
    } catch (err) {
      this.deps.warn(`[batch] step row ${rowId} could not be moved on: ${messageOf(err)}`);
    } finally {
      this.passes.delete(rowId);
    }
  }

  /** One thing is done for the step's items; `again` asks for the next. */
  private async pass(rowId: number): Promise<void> {
    const parent = this.state.parent(rowId);
    if (!parent) return;
    // Asked for by a person and not yet done, or called off and not seen to have stopped: that is gone on with.
    if (this.state.stopPending(rowId) || (parent.row.state === 'running' && this.state.stopRequested(rowId))) return this.stopRun(parent);
    if (!this.state.wanted(rowId)) return;
    const items = this.state.items.list(rowId);
    if (await this.askAboutGone(rowId, items)) {
      this.again.add(rowId);
      return;
    }
    // Before anything is counted: what was carried over is looked at here, also after a restart of the hub.
    if (items.length > 0 && this.state.knownHead(rowId) === null) {
      await this.keepHead(rowId);
      this.again.add(rowId);
      return;
    }
    const unstopped = await this.awaitStopped(rowId, items);
    if (items.length > 0 && items.every(isSettledItem)) {
      if (unstopped.size === 0) await this.finish(parent, items);
      return;
    }
    // Let go of without all of them settled: the row was being given up when the hub stopped.
    if (items.length === 0 || items.some((item) => item.endedAt !== null)) {
      return this.deps.runner().onEnd(rowId, { outcome: 'error', reason: 'batch_interrupted' satisfies BatchStepReason });
    }
    if (await this.takeUp(parent, items, unstopped) || await this.startNext(parent, items, unstopped)) this.again.add(rowId);
  }

  /**
   * Once for a step's row, before its items are moved on: writes down where the batch takes the parent's branch to be (where
   * it was shown to the person, gone on by the run's own steps; else where it is now), and puts to a person the carried
   * items whose work is not in that branch any more.
   */
  private async keepHead(rowId: number): Promise<void> {
    if (this.state.knownHead(rowId) !== null) return;
    const parent = this.state.parent(rowId)!;
    const { target, batch } = parent.snapshot!;
    const now = (await this.deps.workspace.head(parent.run, target)).commit;
    const known = parent.row.attempt === 1 && batch!.resume ? this.state.runHead(parent.run.runId) ?? batch!.resume.parentHead : now;
    const lost = await this.lostCarried(parent, now);
    await this.state.write(rowId, () => {
      if (this.state.knownHead(rowId) !== null) return;
      for (const { itemId, reason, childRunId } of lost) {
        this.state.items.demoteCarried(itemId, reason, now === known ? null : now);
        if (childRunId !== null) this.state.items.insertEarlierRun(itemId, childRunId);
      }
      this.state.setKnownHead(rowId, known);
    });
  }

  /** The carried items whose merged commit cannot be seen in the history of the parent's head. */
  private async lostCarried(parent: BatchParent, head: string): Promise<LostItem[]> {
    const lost: LostItem[] = [];
    for (const item of this.state.items.list(parent.row.id)) {
      const resume = this.state.resumeOf(parent, item.threadId);
      if (item.state !== 'done' || resume?.kind !== 'carry') continue;
      let why: 'carried_missing' | 'carried_unreadable';
      try {
        if (await this.deps.workspace.contains(parent.run, parent.snapshot!.target, resume.commit, head)) continue;
        why = 'carried_missing';
      } catch (err) {
        this.deps.warn(`[batch] what item ${item.id} carries over could not be read: ${redactGitUrlCredentials(messageOf(err))}`);
        why = 'carried_unreadable';
      }
      const childRunId = this.state.items.latestAttempt(this.state.items.origin(resume.fromItemId))?.childRunId ?? null;
      lost.push({ itemId: item.id, reason: `merge_check: ${why}: ${resume.commit}`, childRunId });
    }
    return lost;
  }

  /** An item that waits for a sub-thread that was deleted would wait for ever: a person is asked. */
  private async askAboutGone(rowId: number, items: RunItem[]): Promise<boolean> {
    const present = new Set(items.map((item) => item.threadId));
    for (const item of items) {
      const gone = item.state === 'waiting' ? item.after.filter((threadId) => !present.has(threadId)) : [];
      if (gone.length === 0) continue;
      const reason: BatchItemReason = `dependency_gone: ${gone.map((id) => `#${id}`).join(', ')}`;
      await this.state.write(rowId, () => this.state.items.setState(item.id, 'confirm', reason));
      return true;
    }
    return false;
  }

  /** Looks at what runs: makes the run of an attempt that has none, and takes in or puts to a person what has ended. */
  private async takeUp(parent: BatchParent, items: RunItem[], unstopped: ReadonlySet<number>): Promise<boolean> {
    const rowId = parent.row.id;
    for (const item of items) {
      if (item.state !== 'running' && item.state !== 'merging') continue;
      const attempt = this.state.items.latestAttempt(item.id)!;
      // Not looked at again until the interval is over.
      if (item.state === 'merging' && this.unsettled.has(item.id)) continue;
      if (item.state === 'running') {
        if (attempt.childRunId === null) {
          // A fix that was refused a moment ago waits out the interval; the others go on.
          if (this.launcher.isDelayed(item.id)) continue;
          await this.launcher.launch(rowId, item, attempt);
          return true;
        }
        const outcome = childOutcome(this.state, item.threadId, attempt.childRunId);
        // What has ended is not merged while something may still write to its folder.
        if (outcome === 'working' || (outcome === 'done' && unstopped.has(item.id))) continue;
        if (outcome !== 'done') {
          // A fix can fail over a file that lies where the merge writes: it is named with the failure.
          const blocking = attempt.kind === 'fix' && outcome === 'child_failed' ? await this.launcher.blocking(attempt) : [];
          const reason: BatchItemReason = blocking.length === 0
            ? outcome : `child_failed: fix_blocked_by_untracked: ${namesInReason(blocking)}`;
          await this.state.write(rowId, () => {
            this.state.items.endAttempt(attempt.id);
            this.state.items.setState(item.id, 'confirm', reason);
          });
          return true;
        }
        // Nothing more is merged while a git of an earlier merge may still be at work.
        if (items.some(isUnsettled)) continue;
      }
      await this.merge(rowId, item, attempt, parent.run);
      return true;
    }
    return false;
  }

  /** Asks for the item's merge, or, for one that was asked already, what became of it. */
  private async merge(rowId: number, item: RunItem, attempt: RunAttempt, run: RunRef): Promise<void> {
    const subject: MergeSubject = { itemId: item.id, threadId: item.threadId, parentRunId: run.runId, childRunId: attempt.childRunId! };
    let result: MergeResult | { type: 'not_merged' };
    try {
      if (item.state === 'merging') {
        result = await this.deps.merge.inspect(subject);
      } else {
        const asked = await this.state.write(rowId, () => {
          if (!this.state.wanted(rowId)) return false;
          this.state.items.setState(item.id, 'merging', null);
          this.state.items.setMergeRefs(attempt.id, null, null);
          return true;
        });
        if (!asked) return;
        result = await this.deps.merge.merge(subject);
      }
    } catch (err) {
      // What git said may hold the address of a remote: it goes to the log, not to the reason.
      this.deps.warn(`[batch] item ${item.id} could not be merged: ${redactGitUrlCredentials(messageOf(err))}`);
      result = { type: 'check', reason: 'merge_failed' };
    }
    // Written also when the step was called off meanwhile: what is merged is merged.
    await this.state.write(rowId, () => applyMerge(this.state, rowId, item, attempt, result));
    if (result.type === 'unsettled') this.lookLater(rowId, item.id);
  }

  private lookLater(rowId: number, itemId: number): void {
    this.unsettled.add(itemId);
    setTimeout(() => {
      this.unsettled.delete(itemId);
      this.schedule(rowId);
    }, this.deps.timing.retryMs).unref();
  }

  private async startNext(parent: BatchParent, items: RunItem[], unstopped: ReadonlySet<number>): Promise<boolean> {
    // No new attempt while the one before may still be at work.
    const [next] = startableItems(items, parent.snapshot!.batch!.maxParallel, (id) => this.launcher.isDelayed(id) || unstopped.has(id));
    if (!next) return false;
    await this.launcher.start(parent.row.id, next);
    return true;
  }

  private async finish(parent: BatchParent, items: RunItem[]): Promise<void> {
    const rowId = parent.row.id;
    // Let go of before the step ends, so that no ended step holds a sub-thread; a stop in between ends it on the next pass.
    const result = await this.state.write(rowId, () => {
      if (!this.state.wanted(rowId)) return null;
      this.state.items.endAll(rowId);
      const titles = new Map(parent.snapshot!.batch!.items.map((item) => [item.threadId, item.title]));
      // What a carried item was done with, a fix included, is with the item it was carried over from.
      const leftOf = (item: RunItem): { list: FileList; folder: string } | null => {
        const childRunId = this.state.items.latestAttempt(this.state.items.origin(item.id))?.childRunId;
        const list = childRunId ? leftOfWorktree(this.state.db, childRunId) : null;
        return list && { list, folder: runPlace(this.state.db, childRunId!).path! };
      };
      return batchResult(items, (threadId) => titles.get(threadId)!, (item) => fixUsed(this.state.items, this.state.items.origin(item.id)), leftOf);
    });
    if (result) await this.deps.runner().onEnd(rowId, { outcome: 'done', ...result, choice: null });
  }
}
