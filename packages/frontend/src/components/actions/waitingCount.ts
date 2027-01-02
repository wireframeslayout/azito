// Whose a waiting item is, and how many wait: for the lists, and for what only counts them (the thread list, a tab's name).

import type { WaitingItem } from './actionTypes';

/** Whether the item belongs to the thread or one of its sub-threads. */
export function inThread(item: WaitingItem, threadId: number | undefined): boolean {
  return threadId === undefined || item.threadId === threadId || item.thread?.parent?.id === threadId;
}

/** How many of the items of that kind wait there: the number of a tab, of a row of the thread list and of the actions screen. */
export function countWaiting(items: readonly WaitingItem[], kind: WaitingItem['kind'], threadId: number | undefined): number {
  return items.filter((item) => item.kind === kind && inThread(item, threadId)).length;
}
