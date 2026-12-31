import type { WorkflowRunProgress } from '@azito/contract';
import type { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import type { ITaskRepository } from '../../tasks/Task';
import type { RunItem, SqliteRunItemRepository } from './SqliteRunItemRepository';

type ItemProgress = NonNullable<WorkflowRunProgress['steps'][number]['items']>[number];

export interface BatchProgressDeps {
  items: Pick<SqliteRunItemRepository, 'list' | 'origin' | 'latestAttempt'>;
  runs: Pick<SqliteRunRepository, 'list'>;
  tasks: Pick<ITaskRepository, 'findThreadTask'>;
}

function progressOf(item: RunItem, active: boolean, { items, runs, tasks }: BatchProgressDeps): ItemProgress {
  const carried = item.state === 'done' && item.reason === 'carried';
  // What a carried item was done with is with the item it was carried over from.
  const attempt = items.latestAttempt(carried ? items.origin(item.id) : item.id);
  const { threadId } = item;
  const run = attempt?.childRunId ? runs.list(threadId).find((each) => each.id === attempt.childRunId) : undefined;
  return {
    threadId,
    title: tasks.findThreadTask(threadId)!.title,
    state: carried ? 'carried' : item.state,
    reason: carried ? null : item.reason,
    after: item.after,
    attempt: attempt && !carried ? { number: attempt.number, kind: attempt.kind } : null,
    run: run ? { id: run.id, number: run.number } : null,
    mergedCommit: attempt?.mergedCommit ?? null,
    waitingItem: item.state === 'confirm' && item.endedAt === null && active ? { source: 'run_item', id: String(item.id) } : null,
  };
}

/** The sub-threads of a `threads` step's row, as a screen shows them. */
export function batchProgress(rowId: number, active: boolean, deps: BatchProgressDeps): ItemProgress[] {
  return deps.items.list(rowId).map((item) => progressOf(item, active, deps));
}
