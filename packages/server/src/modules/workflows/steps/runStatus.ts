import type { TaskStatus } from '../../tasks/TaskStatus';
import type { StepRow } from './StepRow';

/** `runs.status` of a run that is going on: a question first, then work, then a person's confirmation. */
export function runStatus(rows: readonly StepRow[], hasQuestion: boolean, finished: boolean): TaskStatus {
  if (hasQuestion) return 'waiting_input';
  if (rows.some((row) => row.state === 'running')) return 'running';
  if (rows.some((row) => row.state === 'confirm')) return 'phase_review';
  if (finished) return 'review';
  throw new Error('A run with nothing running, nothing to confirm and steps left cannot go on');
}
