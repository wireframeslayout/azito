import type { RunRef } from '../../../runs/Run';

const AT_ONCE = 3;

export interface RunRecovery {
  recover(run: RunRef): Promise<void>;
  abandon(run: RunRef, reason: string): Promise<void>;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function recoverOne(runner: RunRecovery, run: RunRef, warn: (message: string) => void): Promise<void> {
  try {
    await runner.recover(run);
  } catch (err) {
    warn(`[steps] run ${run.runId} (task ${run.taskId}) could not be taken up: ${messageOf(err)}`);
    await runner.abandon(run, messageOf(err)).catch((again: unknown) => {
      warn(`[steps] run ${run.runId}: its rows could not be left to a person: ${messageOf(again)}`);
    });
  }
}

/** Takes the runs up, a few at a time. One that fails does not hold up the others. */
export async function recoverRuns(runner: RunRecovery, runs: readonly RunRef[], warn: (message: string) => void): Promise<void> {
  const left = [...runs];
  const takeNext = async (): Promise<void> => {
    for (let run = left.shift(); run; run = left.shift()) await recoverOne(runner, run, warn);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, takeNext));
}
