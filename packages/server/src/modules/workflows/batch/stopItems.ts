import type { StepRunner } from '../steps/StepRunner';
import type { BatchState } from './BatchState';
import type { RunAttempt, RunItem } from './SqliteRunItemRepository';

type ChildStopper = Pick<StepRunner, 'stopAndSettle'>;

/** A reservation no run was made of is withdrawn; a run is stopped. False when it is not seen to have stopped. */
async function stopAttempt(state: BatchState, runner: ChildStopper, rowId: number, item: RunItem, attempt: RunAttempt): Promise<boolean> {
  const childRunId = attempt.childRunId ?? state.runs.findByStartRequest(attempt.startRequestId)?.runId ?? null;
  if (childRunId === null) {
    await state.write(rowId, () => state.items.endAttempt(attempt.id));
    return true;
  }
  if (attempt.childRunId === null) await state.write(rowId, () => state.items.linkAttempt(attempt.id, childRunId));
  const left = await runner.stopAndSettle({ taskId: item.threadId, runId: childRunId });
  await state.write(rowId, () => state.items.setStopPending(attempt.id, left.length > 0));
  return left.length === 0;
}

/**
 * Stops every run the step's items asked for, and lets go of the sub-threads once all of them are seen to have stopped.
 * Resolves with the threads that are not.
 */
export async function stopItems(state: BatchState, runner: ChildStopper, rowId: number): Promise<number[]> {
  const open = state.items.list(rowId).filter((item) => item.endedAt === null);
  const found = await Promise.all(open.map(async (item) => {
    const stopped = await Promise.all(state.items.attempts(item.id).map((attempt) => stopAttempt(state, runner, rowId, item, attempt)));
    return stopped.every(Boolean) ? null : item.threadId;
  }));
  const left = found.filter((threadId) => threadId !== null);
  if (left.length === 0) await state.write(rowId, () => state.items.endAll(rowId));
  return left;
}
