// What a `threads` step does next, from its items alone. No side effects.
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

/** What the step returns once every item is settled. */
export function batchSummary(items: readonly RunItem[], titleOf: (threadId: number) => string): string {
  const merged = items.filter((item) => item.state === 'done').length;
  const notes: Record<string, string> = { no_changes: ' (no changes)', by_hand: ' (taken in by hand)', carried: ' (carried over)' };
  const became = (item: RunItem): string => (item.state === 'done' ? `merged${item.reason === null ? '' : notes[item.reason]}` : 'skipped');
  const lines = items.map((item) => `- #${item.threadId} ${titleOf(item.threadId)}: ${became(item)}`);
  return [`${merged} merged, ${items.length - merged} skipped`, '', ...lines].join('\n');
}
