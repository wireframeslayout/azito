import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { unsupportedStep } from '../steps/runtime/unsupportedStep';
import { stepKindOf } from '../steps/stepKinds';
import { problem, type StartProblem } from './problems';

/** What the steps could not be carried out for, found by making what each partner would be given. */
export function unsupportedProblems(snapshot: WorkflowRunSnapshot, taskId: number, known: readonly StartProblem[]): StartProblem[] {
  // The server has been spoken of as a whole already.
  const serverRefused = known.some((found) => found.code === 'server_unsupported' || found.code === 'isolated_server');
  const found = new Map<string, StartProblem>();
  for (const step of snapshot.steps) {
    const kind = stepKindOf(step);
    // Only a snapshot handed in can name one: a definition of an unknown kind is not read.
    if (!kind) return [problem('unknown_step_kind', `The step "${step.id}" is of a kind this hub cannot carry out`, undefined, step.id)];
    kind.partners(step).forEach((profile, lane) => {
      const unsupported = unsupportedStep(kind.buildStart({
        snapshot, step, taskId, row: { id: 0, runId: 0, attempt: 1, lane, profile }, comment: null, previous: [], retry: [],
      }));
      if (!unsupported || (serverRefused && unsupported.code === 'server_unsupported')) return;
      found.set(`${step.id}\0${unsupported.message}`, problem(unsupported.code, unsupported.message, unsupported.detail, step.id));
    });
  }
  return [...found.values()];
}
