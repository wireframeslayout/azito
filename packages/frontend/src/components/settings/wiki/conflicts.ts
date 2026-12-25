import { pageKey, type HistoryEntry } from './wikiTypes';

/** Pages with a change that was cut short and left out, which nobody has looked at since. `history` is newest first. */
export function openConflicts(history: HistoryEntry[]): HistoryEntry[] {
  const reviewed = new Set<string>();
  const open: HistoryEntry[] = [];
  for (const entry of history) {
    if (entry.kind === 'review' && entry.status === 'done') reviewed.add(pageKey(entry));
    else if (entry.status === 'conflict' && !reviewed.has(pageKey(entry))) open.push(entry);
  }
  return open;
}
