import { conflictedBefore } from './applyMerge';
import type { MergePort } from './MergePort';
import { randomUUID } from 'crypto';
import type { BatchSubChange } from '@azito/shared';
import { redactGitUrlCredentials } from '../../git/redactGitUrlCredentials';
import { ResourceExhaustedError } from '../../servers/resources/ResourceGuard';
import { hashRunSnapshot } from '../snapshot/fingerprint';
import type { SnapshotBatch, SnapshotBatchItem, SnapshotItemResume, SnapshotWorkflowCopy } from '../snapshot/RunSnapshotContent';
import { problem, type StartProblem } from '../start/problems';
import type { WorkflowRunStarter } from '../start/WorkflowRunStarter';
import type { BatchParent, BatchState } from './BatchState';
import type { BatchWorkspace } from './batchWorkspace';
import { childSnapshot, itemFingerprint, type ChildPlace } from './childSnapshot';
import { fixRequest } from './fixRequest';
import type { RunAttempt, RunItem } from './SqliteRunItemRepository';
import { acceptedFiles } from '../steps/stepFiles';

/** How many times in a row an item may be refused before a person is asked. */
const REFUSALS_BEFORE_ASKING = 3;

export interface ItemLauncherDeps {
  state: BatchState;
  workspace: BatchWorkspace;
  merge: Pick<MergePort, 'blockingUntracked'>;
  starter: () => Pick<WorkflowRunStarter, 'startFromSnapshot'>;
  /** Looks at the step's items again. */
  schedule(rowId: number): void;
  retryMs: number;
}

/** What was shown of a sub-thread that is gone on from in its worktree. */
type ResumedWorktree = Extract<SnapshotItemResume, { kind: 'merge' | 'continue' }>;

/** The worktree the attempt before left, when the next one can go on in it. */
interface PreviousPlace {
  path: string;
  branch: string;
  serverName: string;
}

const messageOf = (err: unknown): string => {
  if (!(err instanceof Error)) return String(err);
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? `${code}: ${err.message}` : err.message;
};

/** Makes the run of one item: the attempt is written down first, then the run is asked for under its request ID. */
export class ItemLauncher {
  /** Items refused a moment ago: they wait out the interval, whatever else happens meanwhile. */
  private readonly delayed = new Set<number>();
  private readonly refusals = new Map<number, number>();

  constructor(private readonly deps: ItemLauncherDeps) {}

  isDelayed(itemId: number): boolean {
    return this.delayed.has(itemId);
  }

  /** A person asked for the item again: what it was refused for is counted anew. */
  forget(itemId: number): void {
    this.delayed.delete(itemId);
    this.refusals.delete(itemId);
  }

  /**
   * The worktree of the attempt before, or, for an item with none, the one of before the batch it was shown to go on in,
   * if it is still there and is the thread's newest.
   */
  async previousPlace(item: RunItem): Promise<PreviousPlace | null> {
    const { state, workspace } = this.deps;
    const before = state.items.attempts(item.id).filter((attempt) => attempt.childRunId !== null).at(-1);
    const last = state.runs.lastWorktree(item.threadId);
    if (!last || last.serverName === null) return null;
    if (before) {
      const own = state.db.prepare('SELECT worktree_path AS path FROM runs WHERE id = ?').get(before.childRunId) as { path: string | null } | undefined;
      if (own?.path !== last.path) return null;
    } else {
      const resume = state.resumeOf(state.parent(item.runStepId)!, item.threadId);
      if (resume?.kind !== 'continue' || resume.path !== last.path) return null;
    }
    if (!await workspace.folderExists(last.serverName, last.path)) return null;
    return { path: last.path, branch: last.branch, serverName: last.serverName };
  }

  /** Starts a waiting item. */
  async start(rowId: number, item: RunItem): Promise<void> {
    const { state, workspace } = this.deps;
    const parent = state.parent(rowId)!;
    const resume = state.resumeOf(parent, item.threadId);
    const unused = state.items.attempts(item.id).length === 0;
    // What a person has answered about is taken as it is now.
    if (unused && item.decisionAnswerId === null && (resume?.kind === 'merge' || resume?.kind === 'continue')) {
      const changed = await this.sinceShown(item.threadId, resume);
      if (changed !== null) {
        await this.putChanged(rowId, item.id, resume, changed);
        return;
      }
    }
    if (unused && resume?.kind === 'merge') {
      await this.takeOver(rowId, item.id, resume.childRunId);
      return;
    }
    let baseCommit: string | null;
    try {
      if (await this.previousPlace(item)) baseCommit = null;
      else {
        await workspace.forgetGoneWorktree(parent.snapshot!.target, item.threadId);
        baseCommit = (await workspace.head(parent.run, parent.snapshot!.target)).commit;
      }
    } catch (err) {
      await this.refused(rowId, item.id, null, err);
      return;
    }
    const attempt = await state.write(rowId, () => {
      if (!state.wanted(rowId) || state.items.get(item.id)?.state !== 'waiting') return null;
      state.items.setState(item.id, 'running', null);
      // What was carried over and is done again is done with what is asked now.
      const asked = parent.snapshot!.batch!.items.find((each) => each.threadId === item.threadId)!;
      state.items.setFingerprint(item.id, itemFingerprint(parent.snapshot!, asked));
      // The fix a person asked for again; without its worktree there is nothing it could be made in.
      const fixing = baseCommit === null && state.items.latestAttempt(item.id)?.fixAgain;
      return state.items.insertAttempt(item.id, { kind: fixing ? 'fix' : 'work', startRequestId: randomUUID(), baseCommit });
    });
    if (attempt) await this.launch(rowId, item, attempt);
  }

  /** How the sub-thread's worktree differs from what was shown of it; null when it is as it was. */
  private async sinceShown(threadId: number, shown: ResumedWorktree): Promise<BatchSubChange | null> {
    const { state, workspace } = this.deps;
    const last = state.runs.lastWorktree(threadId);
    try {
      if (!last || last.serverName === null || last.path !== shown.path || !await workspace.folderExists(last.serverName, last.path)) {
        return `worktree_gone: ${shown.path}`;
      }
      const now = await workspace.state(last.serverName, last.path);
      if (now.branch !== shown.branch) return `branch_changed: ${now.branch}`;
      if (now.head !== shown.head) return `head_changed: ${now.head}`;
      // Only to be merged, it was shown with nothing uncommitted but what is accepted as it lies.
      const accepted = shown.kind === 'merge' ? acceptedFiles(state.db, shown.childRunId) : new Set<string>();
      const uncommittedNow = now.uncommittedFiles - now.untracked.filter((path) => accepted.has(path)).length;
      const uncommitted = shown.kind === 'continue' ? shown.uncommittedFiles : 0;
      return uncommittedNow === uncommitted ? null : `uncommitted_changed: ${uncommitted} -> ${uncommittedNow}`;
    } catch (err) {
      return `worktree_unreadable: ${redactGitUrlCredentials(messageOf(err))}`;
    }
  }

  /** Nothing is merged or run: a person is asked. What was only to be merged can still be, as it is now. */
  private async putChanged(rowId: number, itemId: number, shown: ResumedWorktree, changed: BatchSubChange): Promise<void> {
    const { state } = this.deps;
    await state.write(rowId, () => {
      if (!state.wanted(rowId) || state.items.get(itemId)?.state !== 'waiting') return;
      const merging = shown.kind === 'merge';
      state.items.setState(itemId, 'confirm', `${merging ? 'merge_check: sub_changed' : 'resume_changed'}: ${changed}`);
      if (merging) state.items.insertEarlierRun(itemId, shown.childRunId);
    });
  }

  /** The run of a batch before is the item's attempt: it is only merged, as one that has just ended is. */
  private async takeOver(rowId: number, itemId: number, childRunId: number): Promise<void> {
    const { state } = this.deps;
    await state.write(rowId, () => {
      if (!state.wanted(rowId) || state.items.get(itemId)?.state !== 'waiting') return;
      state.items.setState(itemId, 'running', null);
      const attempt = state.items.insertAttempt(itemId, { kind: 'work', startRequestId: randomUUID(), baseCommit: null });
      state.items.linkAttempt(attempt.id, childRunId);
    });
  }

  /** Makes the run of a written attempt, or takes up the one its request ID made already. */
  async launch(rowId: number, item: RunItem, attempt: RunAttempt): Promise<void> {
    const { state } = this.deps;
    let made = state.runs.findByStartRequest(attempt.startRequestId);
    if (!made) {
      try {
        await this.ask(state.parent(rowId)!, item, attempt, () => this.calledOffProblem(rowId, attempt));
      } catch (err) {
        if (!state.runs.findByStartRequest(attempt.startRequestId)) {
          await this.refused(rowId, item.id, attempt, err);
          return;
        }
      }
      made = state.runs.findByStartRequest(attempt.startRequestId);
    }
    // The hub is stopping: the request ID finds the run again.
    if (!made) return;
    await state.write(rowId, () => {
      state.items.linkAttempt(attempt.id, made.runId);
      // A run that was refused a moment ago left its reason on the item.
      if (state.items.get(item.id)?.state === 'running') state.items.setState(item.id, 'running', null);
    });
    this.forget(item.id);
  }

  private async ask(
    parent: BatchParent, item: RunItem, attempt: RunAttempt, beforeCreate: () => StartProblem | null,
  ): Promise<void> {
    const { state, workspace, starter } = this.deps;
    const snapshot = parent.snapshot!;
    const asked = snapshot.batch!.items.find((each) => each.threadId === item.threadId)!;
    const { branch } = await workspace.head(parent.run, snapshot.target);
    let place: ChildPlace;
    if (attempt.baseCommit !== null) {
      place = { base: branch, baseCommit: attempt.baseCommit };
    } else {
      const previous = await this.previousPlace(item);
      if (!previous) throw new Error('worktree_missing: the worktree the attempt was to go on in is not there any more');
      place = { base: branch, continues: { path: previous.path, branch: previous.branch } };
    }
    const made = childSnapshot(snapshot, asked, place, await this.askedOf(snapshot.batch!, asked, attempt));
    const { projectId } = state.db.prepare('SELECT project_id AS projectId FROM tasks WHERE id = ?').get(parent.run.taskId) as { projectId: number };
    await starter().startFromSnapshot(item.threadId, {
      snapshot: made, projectId, fingerprint: hashRunSnapshot(made), serverName: made.target.server.name!, requestId: attempt.startRequestId,
    }, beforeCreate);
  }

  /** The untracked files of the sub-thread's folder that taking the parent's commit in would write over. */
  async blocking(fix: RunAttempt): Promise<string[]> {
    const conflicted = conflictedBefore(this.deps.state.items.attempts(fix.itemId), fix);
    return this.deps.merge.blockingUntracked(conflicted.childRunId!, conflicted.mergeInto!);
  }

  /** Which workflow the attempt's run follows, and what it is asked to do. */
  private async askedOf(
    batch: SnapshotBatch, asked: SnapshotBatchItem, attempt: RunAttempt,
  ): Promise<{ copy: SnapshotWorkflowCopy; request: string }> {
    if (attempt.kind === 'work') return { copy: batch.child, request: asked.request };
    const conflicted = conflictedBefore(this.deps.state.items.attempts(attempt.itemId), attempt);
    const blocking = await this.blocking(attempt);
    const request = fixRequest({ into: conflicted.mergeInto!, files: conflicted.conflictFiles, request: asked.request, blocking });
    return { copy: batch.fix, request };
  }

  /** Why no run is to be made after all, asked right where it would be written. */
  private calledOffProblem(rowId: number, attempt: RunAttempt): StartProblem | null {
    const { state } = this.deps;
    const stands = state.wanted(rowId) && state.items.latestAttempt(attempt.itemId)?.id === attempt.id
      && state.items.latestAttempt(attempt.itemId)!.endedAt === null;
    return stands ? null : problem('batch_called_off', 'The batch does not ask for this run any more');
  }

  /**
   * No run was made: the item waits and is tried again, or is put to a person when the refusal stays. The reservation of a
   * fix is kept and asked again as it is: without it the item would be started as a work run.
   */
  private async refused(rowId: number, itemId: number, attempt: RunAttempt | null, err: unknown): Promise<void> {
    const { state } = this.deps;
    await state.write(rowId, () => {
      const item = state.items.get(itemId)!;
      // Decided or taken up meanwhile.
      if (item.state !== (attempt ? 'running' : 'waiting')) return;
      const fix = attempt?.kind === 'fix';
      if (!state.wanted(rowId)) {
        // What stops the step ends the reservation of a fix.
        if (fix) return;
        if (attempt) state.items.deleteAttempt(attempt.id);
        state.items.setState(itemId, 'waiting', null);
        return;
      }
      const busy = err instanceof ResourceExhaustedError;
      const count = busy ? 0 : (this.refusals.get(itemId) ?? 0) + 1;
      this.refusals.set(itemId, count);
      if (count >= REFUSALS_BEFORE_ASKING) {
        if (attempt) state.items.endAttempt(attempt.id);
        state.items.setState(itemId, 'confirm', `start_refused: ${messageOf(err)}`);
        return;
      }
      if (attempt && !fix) state.items.deleteAttempt(attempt.id);
      state.items.setState(itemId, fix ? 'running' : 'waiting', busy ? 'insufficient_resources' : `start_refused: ${messageOf(err)}`);
      this.delay(rowId, itemId);
    });
  }

  private delay(rowId: number, itemId: number): void {
    this.delayed.add(itemId);
    setTimeout(() => {
      this.delayed.delete(itemId);
      this.deps.schedule(rowId);
    }, this.deps.retryMs).unref();
  }
}
