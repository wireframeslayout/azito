import { createHash } from 'node:crypto';
import type { StepRow } from './StepRow';

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Text that changes when what a confirmation asks changes: the rows, and what a person reads of each. */
export function confirmRev(rows: readonly StepRow[]): string {
  return hash(['confirm', ...[...rows].sort((a, b) => a.id - b.id).map((row) => [row.id, row.reason, row.summary, row.choice])]);
}

export function questionRev(questionId: string, text: string): string {
  return hash(['question', questionId, text]);
}

/** A run that cannot be moved on: there is nothing to answer, only the row that says so. */
export function heldRev(rowId: number): string {
  return hash(['snapshot_mismatch', rowId]);
}
