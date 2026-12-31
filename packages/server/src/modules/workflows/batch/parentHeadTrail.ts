import { writeStepsRun } from '../../runs/runWrite';
import { redactGitUrlCredentials } from '../../git/redactGitUrlCredentials';
import type { RunRef } from '../../runs/Run';
import type { StepStart } from '../steps/StepRuntime';
import type { BatchState } from './BatchState';
import type { BatchWorkspace } from './batchWorkspace';

export interface ParentHeadTrailDeps {
  state: BatchState;
  workspace: Pick<BatchWorkspace, 'head'>;
  warn(message: string): void;
}

/**
 * In a run that goes on from a batch before, follows the parent's branch through the steps that run before (and beside) the
 * batch, so that the batch tells the commits of the run's own steps from those a person added or took away. A step is
 * followed when the branch is, as it starts, where it was shown or where a step before left it; what a step that is
 * followed has at its end is then where the branch is taken to be. One that cannot be followed writes nothing, and the
 * batch stops as for a branch that moved.
 */
export class ParentHeadTrail {
  constructor(private readonly deps: ParentHeadTrailDeps) {}

  async starting({ stepRowId, runId, taskId }: StepStart): Promise<void> {
    const { state } = this.deps;
    const run = { taskId, runId };
    const snapshot = state.store.snapshot(run);
    const shown = snapshot?.batch?.resume?.parentHead;
    if (shown === undefined || state.knownHead(stepRowId) !== null) return;
    await this.follow(run, async () => {
      const { commit } = await this.deps.workspace.head(run, snapshot!.target);
      // One that runs beside a step that is followed shares the folder with it: its commits are that step's too.
      const beside = state.db.prepare("SELECT 1 FROM run_steps WHERE run_id = ? AND id <> ? AND state = 'running' AND batch_head IS NOT NULL LIMIT 1")
        .get(runId, stepRowId) !== undefined;
      if (beside || commit === (state.runHead(runId) ?? shown)) state.setKnownHead(stepRowId, commit);
    });
  }

  /** Before the end of the step is written down: nobody is asked about it yet. */
  async ending(run: RunRef, stepRowId: number): Promise<void> {
    const { state } = this.deps;
    if (state.knownHead(stepRowId) === null) return;
    await this.follow(run, async () => {
      const { commit } = await this.deps.workspace.head(run, state.store.snapshot(run)!.target);
      writeStepsRun(state.db, run, () => state.db.prepare('UPDATE run_steps SET batch_head = ? WHERE run_id = ? AND batch_head IS NOT NULL')
        .run(commit, run.runId));
    });
  }

  private async follow(run: RunRef, read: () => Promise<void>): Promise<void> {
    try {
      await read();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.warn(`[batch] the parent's branch of run ${run.runId} was not followed: ${redactGitUrlCredentials(message)}`);
    }
  }
}
