import type { ThreadActivityEvent } from '@azito/contract';

export interface History {
  events: ThreadActivityEvent[];
  next: string | null;
}

/**
 * The newest page read again, put in front of what is held. A page that shares nothing with it means more happened than
 * one page holds, and the history starts over from the page.
 */
export function mergeHistory(held: History | null, page: History): History {
  if (!held || page.next === null) return page;
  const inPage = new Set(page.events.map((event) => event.id));
  if (!held.events.some((event) => inPage.has(event.id))) return page;
  const oldest = page.events[page.events.length - 1].at;
  // Within the page's time, what the page no longer has is gone.
  const older = held.events.filter((event) => !inPage.has(event.id) && event.at <= oldest);
  return { events: [...page.events, ...older], next: older.length > 0 ? held.next : page.next };
}

export function appendOlder(held: History, page: History): History {
  const known = new Set(held.events.map((event) => event.id));
  return { events: [...held.events, ...page.events.filter((event) => !known.has(event.id))], next: page.next };
}
