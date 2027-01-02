// The boxes a person ticks in the steps of a to-do: their own memo, kept in this browser only. Numbers, never the words.

import { useSyncExternalStore } from 'react';
import { conversationWritesClosed } from '../../lib/browserScope';

export const CHECKS_KEY = 'azito.actions.checks';
/** The to-dos remembered; the one ticked longest ago is dropped first. */
const CHECKS_KEPT = 200;

interface Checks {
  /** The content the boxes were ticked on. */
  rev: number;
  checked: number[];
}

function read(): Record<string, Checks> {
  try {
    const saved = JSON.parse(localStorage.getItem(CHECKS_KEY) ?? 'null') as { v?: unknown; items?: Record<string, Checks> } | null;
    return saved?.v === 1 && saved.items ? saved.items : {};
  } catch {
    // Unreadable, or no storage: as if nothing had been ticked.
    return {};
  }
}

/** Ticks the browser did not take: they stay for as long as the page does. */
const unsaved = new Map<string, Checks>();
const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** False where the browser did not take it. */
function save(key: string, checks: Checks): boolean {
  if (conversationWritesClosed()) return false;
  const items = read();
  delete items[key];
  items[key] = checks;
  const kept = Object.fromEntries(Object.entries(items).slice(-CHECKS_KEPT));
  try {
    localStorage.setItem(CHECKS_KEY, JSON.stringify({ v: 1, items: kept }));
    return true;
  } catch {
    return false;
  }
}

function write(key: string, checks: Checks): void {
  if (save(key, checks)) unsaved.delete(key);
  else unsaved.set(key, checks);
  version += 1;
  listeners.forEach((listener) => listener());
}

/** The ticks of the to-do on the content `rev`; null where none were made on it. The same in every view of it. */
export function useTodoChecks(key: string, rev: number): [number[] | null, (checked: number[]) => void] {
  useSyncExternalStore(subscribe, () => version);
  const saved = unsaved.get(key) ?? read()[key];
  const checked = saved?.rev === rev && Array.isArray(saved.checked) ? saved.checked : null;
  return [checked, (next) => write(key, { rev, checked: next })];
}
