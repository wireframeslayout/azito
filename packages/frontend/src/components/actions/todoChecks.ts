// The boxes a person ticks in the steps of a to-do: their own memo, kept in this browser only. Numbers, never the words.

import { useState } from 'react';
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

function write(key: string, checks: Checks): void {
  if (conversationWritesClosed()) return;
  const items = read();
  delete items[key];
  items[key] = checks;
  const kept = Object.fromEntries(Object.entries(items).slice(-CHECKS_KEPT));
  try {
    localStorage.setItem(CHECKS_KEY, JSON.stringify({ v: 1, items: kept }));
  } catch {
    // A full storage: the ticks stay while the detail is shown.
  }
}

/** The ticks of the to-do on the content `rev`; null where none were made on it. */
export function useTodoChecks(key: string, rev: number): [number[] | null, (checked: number[]) => void] {
  const [made, setMade] = useState<(Checks & { key: string }) | null>(null);
  const saved = made?.key === key ? made : read()[key];
  const checked = saved?.rev === rev && Array.isArray(saved.checked) ? saved.checked : null;
  return [checked, (next) => {
    setMade({ key, rev, checked: next });
    write(key, { rev, checked: next });
  }];
}
