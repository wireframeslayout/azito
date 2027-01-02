// What a thread has already put beside its conversations by itself, so that a tab a person closed stays closed until
// something new waits. Only the names of items, kept in this browser.

import { itemKey, type WaitingRead } from '../actions/actionTypes';
import type { ListKind } from '../actions/listModel';
import { inThread } from '../actions/waitingCount';
import { KEPT_THREADS } from './threadTabsStorage';

export const OFFERED_ACTIONS_KEY = 'azito.frame.next.offeredActions';

/** Newest first. */
type Saved = [threadId: number, keys: string[]][];

/** What the browser did not take: it stays for as long as the page does, so that nothing is offered twice. */
const unsaved = new Map<number, string[]>();

function readSaved(): Saved {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(OFFERED_ACTIONS_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((entry): entry is Saved[number] => Array.isArray(entry) && Array.isArray(entry[1])) : [];
  } catch {
    // Unreadable, or no storage: as if nothing had been offered.
    return [];
  }
}

export function readOffered(threadId: number): string[] {
  return unsaved.get(threadId) ?? readSaved().find(([id]) => id === threadId)?.[1] ?? [];
}

export function writeOffered(threadId: number, keys: string[]): void {
  const saved: Saved = [[threadId, keys], ...readSaved().filter(([id]) => id !== threadId)];
  try {
    localStorage.setItem(OFFERED_ACTIONS_KEY, JSON.stringify(saved.slice(0, KEPT_THREADS)));
    unsaved.delete(threadId);
  } catch {
    unsaved.set(threadId, keys);
  }
}

interface Offer {
  /** The kinds that have something not offered yet, in the order their tabs stand. */
  lists: ListKind[];
  /** What counts as offered once those tabs are there. */
  seen: string[];
}

/**
 * What of a thread is new since `offered`. An item that left the list is forgotten, so that it is new if it waits again (a run
 * asks again under the same name); not where the list cannot tell that it left.
 */
export function offerOf(list: WaitingRead, threadId: number, offered: readonly string[]): Offer {
  const waiting = list.items.filter((item) => inThread(item, threadId));
  const keys = waiting.map(itemKey);
  const cut = list.total > list.items.length;
  const untold = offered.filter((key) => !keys.includes(key) && (cut || list.unavailable.some((source) => key.startsWith(`${source}:`))));
  const fresh = waiting.filter((item) => !offered.includes(itemKey(item)));
  return { lists: (['confirm', 'todo'] as const).filter((kind) => fresh.some((item) => item.kind === kind)), seen: [...keys, ...untold] };
}
