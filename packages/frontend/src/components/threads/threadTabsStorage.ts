export const THREAD_TABS_PREFIX = 'azito.frame.next.thread.';
export const THREAD_TABS_INDEX_KEY = 'azito.frame.next.threadTabs';
/** The threads whose tabs are remembered: the ones opened last. */
export const KEPT_THREADS = 50;

export const threadTabsKey = (threadId: number): string => `${THREAD_TABS_PREFIX}${threadId}`;

/** Ids, the one opened last first; empty when what is saved cannot be read (the tabs themselves are untouched). */
function readIndex(): number[] {
  const saved = localStorage.getItem(THREAD_TABS_INDEX_KEY);
  if (saved === null) return [];
  try {
    const value: unknown = JSON.parse(saved);
    return Array.isArray(value) ? value.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

/** Notes that `shown` are being looked at, and lets go of the tabs of threads opened too long ago and not `open` now. */
export function keepThreadTabs(shown: readonly number[], open: ReadonlySet<number>): void {
  try {
    const index = [...shown, ...readIndex().filter((id) => !shown.includes(id))];
    const kept = index.filter((id, at) => at < KEPT_THREADS || open.has(id));
    for (const id of index.filter((entry) => !kept.includes(entry))) {
      localStorage.removeItem(threadTabsKey(id));
      localStorage.removeItem(`${threadTabsKey(id)}.broken`);
    }
    localStorage.setItem(THREAD_TABS_INDEX_KEY, JSON.stringify(kept));
  } catch (error) {
    // That the browser does not take the tabs is said where they are saved.
    console.error('The list of threads with saved tabs could not be updated', error);
  }
}
