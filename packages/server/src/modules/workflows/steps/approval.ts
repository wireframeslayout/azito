import type { SnapshotStep } from '../snapshot/RunSnapshotContent';
import { StepRequestOutdatedError } from './errors';
import type { StepRowChange } from './SqliteRunStepRepository';
import type { StepRow } from './StepRow';

/** `choice` is for an evaluation only: it gives the answer the row has none of, or takes the place of the one it has. */
/** `recheck` is for a step that pushes only: the hub looks again, after the person has done what was missing. */
export type ConfirmDecision = { type: 'approve'; choice?: string } | { type: 'reject'; comment: string } | { type: 'recheck' };

/** Whether the step is one whose push the hub checks. */
export function pushes(step: SnapshotStep): boolean {
  return 'verify' in step && step.verify === 'push';
}

/** Whether what waits is a push the hub has not found done: it can be looked at again. */
export function canRecheck(step: SnapshotStep, rows: readonly StepRow[]): boolean {
  return pushes(step) && rows.some((row) => row.pushCheck !== 'verified' && row.pushCheck !== 'pr_not_checked');
}

/** What an approval writes into each waiting row, once it is seen that the step can be approved with it. */
export function approval(step: SnapshotStep, rows: readonly StepRow[], choice: string | undefined): Array<[number, StepRowChange]> {
  if (step.kind !== 'evaluate') {
    if (choice !== undefined) throw new StepRequestOutdatedError('invalid_choice', `Step "${step.id}" takes no choice`);
    return rows.map((row) => [row.id, { state: 'done' }]);
  }
  const answers = step.choices.join(', ');
  return rows.map((row) => {
    const answer = choice ?? row.choice;
    if (answer === null) throw new StepRequestOutdatedError('choice_required', `Step "${step.id}" is approved with one of: ${answers}`);
    if (!step.choices.includes(answer)) {
      throw new StepRequestOutdatedError('invalid_choice', `"${answer}" is not an answer of step "${step.id}" (${answers})`);
    }
    return [row.id, { state: 'done', choice: answer }];
  });
}
