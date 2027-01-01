import { NOTHING_MERGED } from '@azito/shared';
import type { SnapshotStep } from '../snapshot/RunSnapshotContent';
import { skipsStep } from '../workflowRoutes';
import type { StepRow } from './StepRow';

export type StepStatus =
  | 'complete'
  /** Not on the route the answers chose. Nothing records this: it follows from the answers. */
  | 'skipped'
  | 'running'
  /** A person's decision is awaited. */
  | 'waiting'
  /** Failed with no retry left: becomes `waiting`. */
  | 'exhausted'
  /** Failed with a retry left: the run goes back. */
  | 'failed'
  | 'ready'
  /** Waits for a step that can still go on. */
  | 'pending'
  /** Behind a failure that sends the run back. */
  | 'blocked';

export interface StepProgress {
  step: SnapshotStep;
  status: StepStatus;
  /** The newest attempt that has a row; 0 for none. */
  attempt: number;
  /** The rows of that attempt, by lane; none for a skipped step, whose rows are from another route. */
  rows: StepRow[];
  /** The newest row this standing follows from: rows of a step behind it count only when younger. */
  since: number;
}

export function isSettled({ status }: StepProgress): boolean {
  return status === 'complete' || status === 'skipped';
}

/** How many times the step failed before its newest attempt. An attempt a person sent back does not count. */
function retriesUsed(rows: readonly StepRow[], newest: number): number {
  const failed = new Set(rows.filter((row) => row.state === 'failed').map((row) => row.attempt));
  for (const row of rows) if (row.state === 'cancelled') failed.delete(row.attempt);
  failed.delete(newest);
  return failed.size;
}

/** The status of rows that are current: they were made after everything they depend on. */
function statusOfAttempt(step: SnapshotStep, all: readonly StepRow[], rows: readonly StepRow[]): StepStatus {
  if (rows.some((row) => row.state === 'running')) return 'running';
  // Sent back by a person (a stopped run is not decided on).
  if (rows.some((row) => row.state === 'cancelled')) return 'ready';
  const failed = rows.some((row) => row.state === 'failed');
  // A failure with no retry left is put to a person at once, together with whatever else waits: one confirmation shows all.
  if (failed && !(step.onFail !== undefined && retriesUsed(all, rows[0].attempt) < (step.maxRetries ?? 0))) return 'exhausted';
  // A confirm row with a reason is a problem a person has to look at before the run goes back for another lane.
  if (rows.some((row) => row.state === 'confirm' && row.reason !== null)) return 'waiting';
  if (failed) return 'failed';
  return rows.some((row) => row.state === 'confirm') ? 'waiting' : 'complete';
}

/**
 * Where each step stands, from the snapshot's steps (each written after the ones it waits for) and the run's rows. Going
 * back needs no mark of its own: the new rows of the step gone back to are younger than the rows behind it, which
 * therefore no longer count.
 */
export function stepProgress(steps: readonly SnapshotStep[], rows: readonly StepRow[]): Map<string, StepProgress> {
  const result = new Map<string, StepProgress>();
  // A batch that took nothing in, and all that waits for it, also through others: there is nothing to go on with,
  // whatever else they wait for. Unlike a route not chosen, whose joins go on from the routes that were.
  const emptied = new Set<string>();
  for (const step of steps) {
    const own = rows.filter((row) => row.stepId === step.id);
    const attempt = own.reduce((max, row) => Math.max(max, row.attempt), 0);
    const newest = own.filter((row) => row.attempt === attempt).sort((a, b) => a.lane - b.lane);
    const deps = step.after.map((id) => result.get(id)!);
    const after = Math.max(0, ...deps.map((dep) => dep.since));
    let status: StepStatus;
    if (deps.every(isSettled)) {
      const ran = (id: string) => result.get(id)!.status === 'complete';
      const behindNothing = step.after.some((id) => emptied.has(id));
      if (behindNothing) emptied.add(step.id);
      if (behindNothing || skipsStep(step, ran, (id) => result.get(id)!.rows[0].choice)) {
        result.set(step.id, { step, status: 'skipped', attempt, rows: [], since: after });
        continue;
      }
      const current = newest.length > 0 && newest.every((row) => row.id > after);
      status = current ? statusOfAttempt(step, own, newest) : 'ready';
    } else {
      const behindFailure = deps.some((dep) => dep.status === 'failed' || dep.status === 'blocked');
      status = behindFailure ? 'blocked' : 'pending';
    }
    if (status === 'complete' && newest.some((row) => row.reason === NOTHING_MERGED)) emptied.add(step.id);
    result.set(step.id, { step, status, attempt, rows: newest, since: Math.max(0, ...newest.map((row) => row.id)) });
  }
  return result;
}
