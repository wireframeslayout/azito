import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { unsupportedStep } from '../steps/runtime/unsupportedStep';
import { BATCH_NOT_AVAILABLE, stepKindOf, UNKNOWN_STEP_KIND } from '../steps/stepKinds';
import { isBatchStart } from '../steps/StepRuntime';
import { problem, type StartProblem } from './problems';

/** Why the step, of a kind this hub cannot carry out, is not started. */
export function unavailableProblem(stepId: string, code: string): StartProblem {
  const message = code === BATCH_NOT_AVAILABLE
    ? 'This version cannot carry out a batch of sub-threads yet'
    : `The step "${stepId}" is of a kind this hub cannot carry out`;
  return problem(code, message, undefined, stepId);
}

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
      // A batch is read and shown, and not started yet.
      if (!kind || step.kind === 'threads') {
        const code = kind ? BATCH_NOT_AVAILABLE : UNKNOWN_STEP_KIND;
        if (known.some((each) => each.code === code && each.stepId === step.id)) continue;
        found.set(`${step.id}\0${code}`, unavailableProblem(step.id, code));
        continue;
      }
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
