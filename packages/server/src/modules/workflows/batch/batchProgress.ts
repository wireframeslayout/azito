import type { SqliteDatabase } from '../../../shared/db/Database';
import { leftOfWorktree } from '../steps/stepFiles';
import type { WorkflowRunProgress } from '@azito/contract';
import type { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import type { ITaskRepository } from '../../tasks/Task';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import type { SnapshotBatch, SnapshotBatchItem } from '../snapshot/RunSnapshotContent';
import { runProgressView } from '../steps/runProgressView';
import type { SqliteRunStepRepository, WaitingStepRow } from '../steps/SqliteRunStepRepository';
import type { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import type { StepRunner } from '../steps/StepRunner';
import { isItemStopped } from './childStops';
import { isSettledItem } from './decideBatch';
import type { RunAttempt, RunItem, SqliteRunItemRepository } from './SqliteRunItemRepository';

type ItemProgress = NonNullable<WorkflowRunProgress['steps'][number]['items']>[number];

export interface BatchProgressDeps {
  db: SqliteDatabase;
  items: Pick<SqliteRunItemRepository, 'list' | 'get' | 'origin' | 'latestAttempt' | 'attempts'>;
  runs: Pick<SqliteRunRepository, 'list' | 'findByStartRequest'>;
  tasks: Pick<ITaskRepository, 'findThreadTask'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  rows: Pick<SqliteRunStepRepository, 'listWaiting'>;
  store: Pick<SqliteStepsRunStore, 'questions' | 'isActive'>;
  runner: Pick<StepRunner, 'unstopped'>;
}

/** The parent's run, as it bears on what is said of its items. */
export interface BatchStanding {
  rowId: number;
  active: boolean;
  stopping: boolean;
  batch: SnapshotBatch;
}

/** Where the sub-thread's run is, of one that is being carried out. */
interface ChildAt {
  current: ItemProgress['current'];
  waitingItem: ItemProgress['waitingItem'];
}

const NOWHERE: ChildAt = { current: null, waitingItem: null };

function childAt(
  item: RunItem, attempt: RunAttempt, rows: readonly WaitingStepRow[], batch: SnapshotBatch, { store }: BatchProgressDeps,
): ChildAt {
  const run = { taskId: item.threadId, runId: attempt.childRunId! };
  const { steps } = attempt.kind === 'fix' ? batch.fix : batch.child;
  const view = runProgressView(steps, rows, store.questions(run), store.isActive(run));
  const asking = view.find((step) => step.status === 'confirm');
  if (asking) return { current: { label: asking.label, status: 'confirm' }, waitingItem: asking.waitingItem };
  const running = view.filter((step) => step.status === 'running');
  if (running.length === 0) return NOWHERE;
  return { current: { label: running.map((step) => step.label).join(', '), status: 'running' }, waitingItem: null };
}

function progressOf(item: RunItem, at: ChildAt, standing: BatchStanding, deps: BatchProgressDeps): ItemProgress {
  const { items, runs, tasks, threads } = deps;
  const carried = item.state === 'done' && item.reason === 'carried';
  // What a carried item was done with is with the item it was carried over from.
  const attempt = items.latestAttempt(carried ? items.origin(item.id) : item.id);
  const { threadId } = item;
  const run = attempt?.childRunId ? runs.list(threadId).find((each) => each.id === attempt.childRunId) : undefined;
  // An item that had nothing to take in was recorded at the parent's head of that moment, which is another's commit.
  const broughtNothing = (carried ? items.get(items.origin(item.id))! : item).reason === 'no_changes';
  const asked = item.state === 'confirm' && item.endedAt === null && standing.active;
  // What runs while the batch does is not said to be left over.
  const overdue = !standing.active || standing.stopping || isSettledItem(item);
  return {
    threadId,
    title: tasks.findThreadTask(threadId)!.title,
    state: carried ? 'carried' : item.state,
    archived: threads.find(threadId)!.archivedAt !== null,
    reason: carried ? null : item.reason,
    after: item.after,
    attempt: attempt && !carried ? { number: attempt.number, kind: attempt.kind } : null,
    run: run ? { id: run.id, number: run.number } : null,
    mergedCommit: broughtNothing ? null : attempt?.mergedCommit ?? null,
    left: attempt?.childRunId ? leftOfWorktree(deps.db, attempt.childRunId) : null,
    current: at.current,
    unstopped: item.endedAt === null && overdue && !isItemStopped(item, deps),
    waitingItem: asked ? { source: 'run_item', id: String(item.id) } : at.waitingItem,
  };
}

/** A sub-thread that was deleted took its item with it: what the snapshot says of it is what is left. */
function deletedItem({ threadId, title, after }: SnapshotBatchItem): ItemProgress {
  return {
    threadId, title, state: 'deleted', archived: false, reason: null, after, attempt: null, run: null, mergedCommit: null,
    left: null, current: null, unstopped: false, waitingItem: null,
  };
}

/** The sub-threads of a `threads` step's row, as a screen shows them, in the order of the snapshot. */
export function batchProgress(standing: BatchStanding, deps: BatchProgressDeps): ItemProgress[] {
  const items = deps.items.list(standing.rowId);
  const atWork = items.filter((item) => item.state === 'running').flatMap((item) => {
    const attempt = deps.items.latestAttempt(item.id)!;
    return attempt.childRunId === null ? [] : [{ item, attempt }];
  });
  // The rows of all the sub-threads' runs at once.
  const rows = deps.rows.listWaiting(atWork.map(({ attempt }) => attempt.childRunId!));
  const at = new Map(atWork.map(({ item, attempt }) => [
    item.threadId, childAt(item, attempt, rows.filter((row) => row.runId === attempt.childRunId), standing.batch, deps),
  ]));
  const byThread = new Map(items.map((item) => [item.threadId, item]));
  return standing.batch.items.flatMap((asked) => {
    const item = byThread.get(asked.threadId);
    if (item) return [progressOf(item, at.get(asked.threadId) ?? NOWHERE, standing, deps)];
    // With no item and still there, the items were never written down.
    return deps.tasks.findThreadTask(asked.threadId) ? [] : [deletedItem(asked)];
  });
}
