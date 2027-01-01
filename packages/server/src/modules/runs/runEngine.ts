import type { Task } from '../tasks/Task';
import type { TaskStatus } from '../tasks/TaskStatus';
import type { RunEngine } from './Run';

/** The code of the 409 answer every legacy entry point gives a run of the new execution system. */
export const RUN_ENGINE_UNSUPPORTED_CODE = 'run_engine_unsupported';

/** A run was handed to an entry point of the other execution system. */
export class RunEngineUnsupportedError extends Error {
  constructor(readonly taskId: number, readonly engine: RunEngine) {
    super(engine === 'steps'
      ? `Task ${taskId}: runs of engine "${engine}" belong to the new execution system; the current execution path does not touch them`
      : `Task ${taskId}: runs of engine "${engine}" belong to the current execution path; the new execution system does not touch them`);
    this.name = 'RunEngineUnsupportedError';
  }
}

const WORKING_STATUSES: readonly TaskStatus[] = ['running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval'];

/** An entry point that goes on with the task's current run must leave a run of the new execution system alone. */
export function assertLegacyContinuation(task: Pick<Task, 'id' | 'runEngine'>): void {
  if (task.runEngine === 'steps') throw new RunEngineUnsupportedError(task.id, task.runEngine);
}

/**
 * Starting a run is refused for a `steps` run that has not begun (it is waiting to be started) or is still working. A `steps`
 * run that has ended may be followed by a new `legacy` run.
 */
export function assertLegacyStart(task: Pick<Task, 'id' | 'runEngine' | 'runStarted' | 'status'>): void {
  if (task.runEngine !== 'steps') return;
  if (!task.runStarted || WORKING_STATUSES.includes(task.status)) throw new RunEngineUnsupportedError(task.id, task.runEngine);
}

/** A Unit execution would make anew the worktree a workflow run left, with what is not committed in it. */
export class RunWorktreeKeptError extends Error {
  readonly code = 'steps_worktree_kept';

  constructor(readonly taskId: number, readonly path: string) {
    super(`Task ${taskId}: the worktree of its workflow run is still at ${path}. Nothing was changed: move or remove it, then run the task again`);
    this.name = 'RunWorktreeKeptError';
  }
}

/** A workflow run was stopped and its partner is not known to have. */
export class StepsStillRunningError extends Error {
  readonly code = 'steps_still_running';

  constructor(readonly taskId: number) {
    super(`Task ${taskId}: a conversation of its workflow run is not known to have stopped. Stop the run again, then try once more`);
    this.name = 'StepsStillRunningError';
  }
}

/** A sub-thread a batch of another thread is carrying out was asked for something that would take it away from the batch. */
export class OwnedByBatchError extends Error {
  readonly code = 'owned_by_batch';

  constructor(readonly taskId: number, readonly parentThreadId: number) {
    super(`Thread ${taskId} is being carried out by the batch of thread ${parentThreadId}: stop the batch, or wait for it to end`);
    this.name = 'OwnedByBatchError';
  }
}

export function assertNotOwnedByBatch(taskId: number, parentThreadId: number | null): void {
  if (parentThreadId !== null) throw new OwnedByBatchError(taskId, parentThreadId);
}

/** Translates the errors of this module for routes whose catch turns unknown errors into 400/500. */
export function replyToRunEngineError(err: unknown, reply: { status: (code: number) => { send: (body: unknown) => unknown } }): boolean {
  if (err instanceof RunEngineUnsupportedError) {
    reply.status(409).send({ error: err.message, code: RUN_ENGINE_UNSUPPORTED_CODE });
    return true;
  }
  if (err instanceof OwnedByBatchError) {
    reply.status(409).send({ error: err.message, code: err.code, parentThreadId: err.parentThreadId });
    return true;
  }
  if (err instanceof RunWorktreeKeptError || err instanceof StepsStillRunningError) {
    reply.status(409).send({ error: err.message, code: err.code });
    return true;
  }
  return false;
}
