// The row the keyboard is on, one for each list. Outside React, so that moving redraws the two rows it concerns only.

import { useSyncExternalStore } from 'react';

export function createRowCursor() {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (key: string | null) => {
      if (key === current) return;
      current = key;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type RowCursor = ReturnType<typeof createRowCursor>;

export function useIsCurrentRow(cursor: RowCursor, key: string): boolean {
  return useSyncExternalStore(cursor.subscribe, () => cursor.get() === key);
}
