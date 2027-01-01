import type { BatchItemReason } from '@azito/shared';
import { isStoppedByPerson } from '../../../shared/db/stoppedByPerson';
import type { TaskStatus } from '../../tasks/TaskStatus';
import { SqliteRunStepRepository } from '../steps/SqliteRunStepRepository';
import type { BatchState } from './BatchState';

/** Where the run of an item stands. It is read from the run each time, and kept nowhere. */
export type ChildOutcome = 'working' | 'done' | Extract<BatchItemReason, 'child_failed' | 'child_stopped' | 'child_lost'>;

export function childOutcome(state: BatchState, threadId: number, childRunId: number): ChildOutcome {
  const run = state.db.prepare('SELECT status FROM runs WHERE id = ?').get(childRunId) as { status: TaskStatus } | undefined;
  if (!run) return 'child_lost';
  if (run.status === 'review') return 'done';
  if (run.status === 'failed') {
    const stopped = new SqliteRunStepRepository(state.db).list(childRunId).some((row) => isStoppedByPerson(row.reason));
    return stopped ? 'child_stopped' : 'child_failed';
  }
  return state.store.isActive({ taskId: threadId, runId: childRunId }) ? 'working' : 'child_lost';
}
