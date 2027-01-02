// What a thread has already put beside its conversations by itself, so that a tab a person closed stays closed until
// something new waits. Only the names of items, kept for this window of the browser and over its reloads: what another
// window has put beside its own conversations is not on this one's screen.

import { itemKey, type WaitingItem, type WaitingRead } from '../actions/actionTypes';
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
    const value: unknown = JSON.parse(sessionStorage.getItem(OFFERED_ACTIONS_KEY) ?? '[]');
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
    sessionStorage.setItem(OFFERED_ACTIONS_KEY, JSON.stringify(saved.slice(0, KEPT_THREADS)));
    unsaved.delete(threadId);
  } catch {
    unsaved.set(threadId, keys);
  }
}

interface Offer {
  /** The kinds that have something new to be put beside the conversations, in the order their tabs stand. */
  lists: ListKind[];
  /** What is remembered as offered from now on, whether or not anything is put. */
  kept: string[];
  /** What is remembered once the tabs of `lists` are there. */
  put: string[];
}

/**
 * What the thread's own conversations ask of the person on the spot: a permission to do something, a question of the agent.
 * It is answered in the conversation, so it brings no tab up by itself; it is in the lists and counts all the same.
 */
const isAskedInItsConversation = (item: WaitingItem, threadId: number): boolean => item.source === 'session_request' && item.threadId === threadId;

/**
 * What of a thread is to be put and remembered, from what waits and what was offered before. An item that left the list is
 * forgotten, so that it is new if it waits again (a run asks again under the same name); not where the list cannot tell that
 * it left.
 */
export function offerOf(list: WaitingRead, threadId: number, offered: readonly string[]): Offer {
  const waiting = list.items.filter((item) => inThread(item, threadId));
  const keys = new Set(waiting.map(itemKey));
  const cut = list.total > list.items.length;
  const kept = offered.filter((key) => keys.has(key) || cut || list.unavailable.some((source) => key.startsWith(`${source}:`)));
  const fresh = waiting.filter((item) => !offered.includes(itemKey(item)) && !isAskedInItsConversation(item, threadId));
  return {
    lists: (['confirm', 'todo'] as const).filter((kind) => fresh.some((item) => item.kind === kind)),
    kept,
    put: [...kept, ...fresh.map(itemKey)],
  };
}
