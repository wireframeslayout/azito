import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { unsupportedStep } from '../steps/runtime/unsupportedStep';
import { stepKindOf, UNKNOWN_STEP_KIND } from '../steps/stepKinds';
import { isBatchStart } from '../steps/StepRuntime';
import { problem, type StartProblem } from './problems';

/**
 * What the steps could not be carried out for, found by making what each partner would be given. The steps of the
 * workflows a batch runs are looked at as those of the snapshot itself are.
 */
export function unsupportedProblems(snapshot: WorkflowRunSnapshot, taskId: number, known: readonly StartProblem[]): StartProblem[] {
  // The server has been spoken of as a whole already.
  const serverRefused = known.some((found) => found.code === 'server_unsupported' || found.code === 'isolated_server');
  const found = new Map<string, StartProblem>();
  const lists = [snapshot.steps, ...(snapshot.batch ? [snapshot.batch.child.steps, snapshot.batch.fix.steps] : [])];
  for (const steps of lists) {
    for (const step of steps) {
      const kind = stepKindOf(step);
      if (!kind) {
        found.set(`${step.id}\0${UNKNOWN_STEP_KIND}`, problem(UNKNOWN_STEP_KIND, `The step "${step.id}" is of a kind this hub cannot carry out`, undefined, step.id));
        continue;
      }
      // A batch asks no partner of its own: the steps its sub-threads are run with are in the lists.
      if (step.kind === 'threads') continue;
      kind.partners(step).forEach((profile, lane) => {
        const start = kind.buildStart({
          snapshot: { ...snapshot, steps }, step, taskId, row: { id: 0, runId: 0, attempt: 1, lane, profile },
          comment: null, previous: [], retry: [],
        });
        const unsupported = isBatchStart(start) ? null : unsupportedStep(start);
        if (!unsupported || (serverRefused && unsupported.code === 'server_unsupported')) return;
        found.set(`${step.id}\0${unsupported.message}`, problem(unsupported.code, unsupported.message, unsupported.detail, step.id));
      });
    }
  }
  return [...found.values()];
}
