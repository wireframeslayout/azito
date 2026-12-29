import type { SnapshotStep } from '../snapshot/RunSnapshotContent';
import { StepRequestOutdatedError } from './errors';
import type { StepRowChange } from './SqliteRunStepRepository';
import type { StepRow } from './StepRow';

/** `choice` is for an evaluation only: it gives the answer the row has none of, or takes the place of the one it has. */
export type ConfirmDecision = { type: 'approve'; choice?: string } | { type: 'reject'; comment: string };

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
