import { randomUUID } from 'crypto';
import type { BatchState } from './BatchState';
import type { MergeResult } from './MergePort';
import type { RunAttempt, RunItem, SqliteRunItemRepository } from './SqliteRunItemRepository';

/** The attempt whose merge conflicted, which `fix` is to take in: the one before it, fixes made again passed over. */
export function conflictedBefore(attempts: readonly RunAttempt[], fix: RunAttempt): RunAttempt {
  return attempts.filter((each) => each.number < fix.number && !each.fixAgain).at(-1)!;
}

/** An item is given one run to resolve a conflict, ever: whether it has been made. */
export function fixUsed(items: Pick<SqliteRunItemRepository, 'attempts'>, itemId: number): boolean {
  return items.attempts(itemId).some((each) => each.kind === 'fix' && each.childRunId !== null);
}

/**
 * Writes what became of an item's merge. Called inside the transaction of `state.write`. A conflict is given one run to
 * resolve it, ever; after that, or when the step asks for nothing more, a person looks.
 */
export function applyMerge(
  state: BatchState, rowId: number, item: RunItem, attempt: RunAttempt, result: MergeResult | { type: 'not_merged' },
): void {
  const { items } = state;
  if (result.type === 'not_merged') return items.setState(item.id, 'running', null);
  // Neither the attempt ends nor the sub-thread is let go of: that git may still commit to the parent.
  if (result.type === 'unsettled') return items.setState(item.id, 'merging', result.reason);
  items.endAttempt(attempt.id);
  if (result.type === 'merged') {
    items.setMerged(attempt.id, result.commit);
    state.setKnownHead(rowId, result.commit);
    // Only the batch's own merge: a note says the commit is one that was found, which a person may have made.
    const into = result.note === undefined ? items.latestAttempt(item.id)!.mergeInto : null;
    if (into !== null) items.advanceSeenHead(rowId, into, result.commit);
    items.setState(item.id, 'done', result.note ?? null);
  } else if (result.type === 'check') {
    items.setSeenHead(item.id, result.head ?? null);
    items.setState(item.id, 'confirm', `merge_check: ${result.reason}`);
  } else {
    items.setConflictFiles(attempt.id, result.files);
    if (fixUsed(items, item.id) || !state.wanted(rowId)) return items.setState(item.id, 'confirm', 'merge_conflict');
    items.insertAttempt(item.id, { kind: 'fix', startRequestId: randomUUID(), baseCommit: null });
    items.setState(item.id, 'running', null);
  }
}
