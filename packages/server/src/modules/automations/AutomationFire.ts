import { createHash } from 'crypto';
import type { AutomationFireView } from '@azito/contract';
import { canonicalJson } from '../workflows/snapshot/fingerprint';

/** What a fire is given to work on, as it was when the fire was made. */
export interface FireInput {
  title: string;
  request: string;
  /** Who wrote an issue's text; null for what an operator wrote. */
  author: string | null;
  fetchedAt: string;
}

/**
 * One time an automation runs. The state of its run is not copied here: a fire holds the way to the start, and what the
 * run came to once it has ended.
 */
export interface AutomationFire extends AutomationFireView {
  automationId: number;
  /** The settings it was made under. */
  automationRev: number;
  /** The approval a `due` fire was made under; null for one that was tried. */
  approvalNo: number | null;
  /** The scheduled time of a `due` fire. */
  dueAt: string | null;
  input: FireInput;
  /** The ID the run is started with: a run that holds it is this fire's run. */
  startRequestId: string;
  /** Since when there has been no room on the server; null when it has not been short of it. */
  waitingSince: string | null;
}

export const hashFireInput = ({ title, request, author }: FireInput): string => (
  createHash('sha256').update(canonicalJson({ title, request, author })).digest('hex')
);

export function fireView(fire: AutomationFire): AutomationFireView {
  const { id, number, kind, state, outcome, reason, reasonDetail, childThreadId, runId, cancelRequested, createdAt, endedAt } = fire;
  return { id, number, kind, state, outcome, reason, reasonDetail, childThreadId, runId, cancelRequested, createdAt, endedAt };
}
