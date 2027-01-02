// What a `threads` step does next, from its items alone. No side effects.
import type { FileList } from '@azito/contract';
import { jsonName } from '../steps/stepFiles';
import { NOTHING_MERGED, type BatchStepReason } from '@azito/shared';
import type { RunItem } from './SqliteRunItemRepository';

/** A person decided to go on without it, or it is in. */
export function isSettledItem({ state }: RunItem): boolean {
  return state === 'done' || state === 'skipped';
}

/** The waiting items whose turn it is, in the order of the snapshot, as many as there is room for. */
export function startableItems(items: readonly RunItem[], maxParallel: number, delayed: (itemId: number) => boolean): RunItem[] {
  const settled = new Set(items.filter(isSettledItem).map((item) => item.threadId));
  const working = items.filter((item) => item.state === 'running' || item.state === 'merging').length;
  return items
    .filter((item) => item.state === 'waiting' && !delayed(item.id) && item.after.every((threadId) => settled.has(threadId)))
    .slice(0, Math.max(0, maxParallel - working));
}

/** The unsettled items that wait for the thread, directly or through others, in the order of the snapshot. */
export function dependentsOf(items: readonly RunItem[], threadId: number): RunItem[] {
  const reached = new Set([threadId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const item of items) {
      if (reached.has(item.threadId) || isSettledItem(item) || !item.after.some((id) => reached.has(id))) continue;
      reached.add(item.threadId);
      grew = true;
    }
  }
  return items.filter((item) => item.threadId !== threadId && reached.has(item.threadId));
}

const LEFT_NAMED = 5;

/**
 * What the step returns once every item is settled, for the steps after it: which sub-threads are in (`fixed`: a run
 * resolved a conflict of theirs) and which were skipped, and why. `reason` says when none is in.
 */
export function batchResult(
  items: readonly RunItem[], titleOf: (threadId: number) => string, fixed: (item: RunItem) => boolean,
  leftOf: (item: RunItem) => FileList | null,
): { summary: string; reason: BatchStepReason | null } {
  const merged = items.filter((item) => item.state === 'done').length;
  const notes: Record<string, string> = { no_changes: ' (no changes)', by_hand: ' (taken in by hand)', carried: ' (carried over)' };
  const became = (item: RunItem): string => {
    if (item.state !== 'done') return `skipped${item.reason === null ? '' : ` (${item.reason})`}`;
    return `merged${item.reason === null ? '' : notes[item.reason]}${fixed(item) ? ' (a conflict was fixed)' : ''}`;
  };
  // What is in no commit is said where the person approves the whole.
  const leftLine = (item: RunItem): string => {
    const left = item.state === 'done' ? leftOf(item) : null;
    if (left === null) return '';
    const names = left.names.slice(0, LEFT_NAMED).map(jsonName).join(', ');
    const more = left.total > LEFT_NAMED ? ` and ${left.total - LEFT_NAMED} more` : '';
    return `\n  ${left.total} file(s) not committed: ${names}${more}`;
  };
  // One line each, whatever a title holds.
  const lines = items.map((item) => `- #${item.threadId} ${titleOf(item.threadId).replace(/\s+/g, ' ')}: ${became(item)}${leftLine(item)}`);
  return {
    summary: [`${merged} merged, ${items.length - merged} skipped`, '', ...lines].join('\n'),
    reason: merged === 0 ? NOTHING_MERGED : null,
  };
}
