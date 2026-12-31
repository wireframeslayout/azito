import type { RunRef } from '../../runs/Run';
import type { StepRunner } from '../steps/StepRunner';
import type { BatchState } from './BatchState';
import type { RunAttempt, RunItem } from './SqliteRunItemRepository';

type ChildRunner = Pick<StepRunner, 'stopAndSettle' | 'unstopped'>;

/**
 * The one place that says whether the runs asked for an item have stopped, and that stops them. A sub-thread is let go of,
 * its step is ended and a new attempt of it is made only once this says so: a run is written `failed` before its partners
 * are seen to have stopped, so its status alone says nothing of them.
 */
export class ChildStops {
  constructor(private readonly state: BatchState, private readonly runner: () => ChildRunner) {}

  /** No run of the item goes on, and no partner of one of the sub-thread's runs may still be at work. */
  isStopped(item: RunItem): boolean {
    const attempts = this.state.items.attempts(item.id);
    if (attempts.length === 0) return true;
    const goesOn = attempts.some((attempt) => {
      const run = this.childRun(item, attempt);
      return run === null ? attempt.endedAt === null : this.state.store.isActive(run);
    });
    return !goesOn && this.runner().unstopped(item.threadId).length === 0;
  }

  /** Stops every run the item asked for, and withdraws what was only written down. Resolves with `isStopped`. */
  async stop(rowId: number, item: RunItem): Promise<boolean> {
    await Promise.all(this.state.items.attempts(item.id).map((attempt) => this.stopAttempt(rowId, item, attempt)));
    return this.isStopped(item);
  }

  private childRun(item: RunItem, attempt: RunAttempt): RunRef | null {
    const runId = attempt.childRunId ?? this.state.runs.findByStartRequest(attempt.startRequestId)?.runId ?? null;
    return runId === null ? null : { taskId: item.threadId, runId };
  }

  private async stopAttempt(rowId: number, item: RunItem, attempt: RunAttempt): Promise<void> {
    const run = this.childRun(item, attempt);
    if (!run) {
      await this.state.write(rowId, () => this.state.items.endAttempt(attempt.id));
      return;
    }
    if (attempt.childRunId === null) await this.state.write(rowId, () => this.state.items.linkAttempt(attempt.id, run.runId));
    const left = await this.runner().stopAndSettle(run);
    await this.state.write(rowId, () => this.state.items.setStopPending(attempt.id, left.length > 0));
  }
}
