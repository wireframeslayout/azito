import { createHash } from 'node:crypto';
import type { SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { laneName } from './laneName';
import { lanesOf } from './stepKinds';
import { stepProgress } from './stepStatus';
import type { StepRow } from './StepRow';

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** What the steps before returned, as a person who decides on a step reads it. */
export interface PreviousSummary {
  name: string;
  summary: string | null;
  /** The hub put the summary together itself (the count of a batch), with titles in it as they were written. */
  byHub: boolean;
}

export function previousSummaries(snapshot: WorkflowRunSnapshot, step: SnapshotStep, rows: readonly StepRow[]): PreviousSummary[] {
  const progress = stepProgress(snapshot.steps, rows);
  return step.after.flatMap((id) => {
    const earlier = progress.get(id)!;
    return earlier.rows.map((row) => ({
      name: laneName({ stepId: id, lane: row.lane, lanes: lanesOf(earlier.step), profile: row.profile }) ?? earlier.step.label,
      summary: row.summary,
      byHub: earlier.step.kind === 'threads',
    }));
  });
}

/** Text that changes when what a confirmation asks changes: the rows, what a person reads of each, and of the steps before. */
export function confirmRev(rows: readonly StepRow[], previous: readonly PreviousSummary[]): string {
  // A push that was looked at again and found as before is a new thing to answer.
  const shown = [...rows].sort((a, b) => a.id - b.id)
    .map((row) => [row.id, row.reason, row.summary, row.choice, ...(row.pushTold ? [row.decisionAnswerId] : [])]);
  return hash(['confirm', shown, previous.map(({ name, summary }) => [name, summary])]);
}

export function questionRev(questionId: string, text: string, previous: readonly PreviousSummary[]): string {
  return hash(['question', questionId, text, previous.map(({ name, summary }) => [name, summary])]);
}

/** A run that cannot be moved on: there is nothing to answer, only the row that says so. */
export function heldRev(rowId: number): string {
  return hash(['snapshot_mismatch', rowId]);
}
