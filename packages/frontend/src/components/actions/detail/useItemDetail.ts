import { useCallback, useEffect, useRef } from 'react';
import type { ActionStore } from '../actionStore';
import { useActionState } from '../useWaitingItems';
import { readDetail } from './readDetail';

/** Moving through rows reads only where it stops. */
export const SETTLE_MS = 150;
/** Between two reads that notices ask for. The last notice is always followed by one. */
export const REREAD_GAP_MS = 1000;

/** Reads the item of `key` once it has been shown for a moment, and again when the list has been read, while it is on screen. */
export function useItemDetail(store: ActionStore, key: string, visible: boolean): void {
  const list = useActionState(store, (state) => state.list);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const due = useRef(false);
  const lastRead = useRef(-Infinity);
  const onScreen = useRef(visible);
  onScreen.current = visible;
  const firstList = useRef(list);

  const schedule = useCallback((wait: number) => {
    due.current = true;
    // One that waits already is not put off, or notices that keep coming would never let it run.
    if (!onScreen.current || timer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      due.current = false;
      lastRead.current = performance.now();
      void readDetail(store, key);
    }, wait);
  }, [store, key]);

  useEffect(() => {
    schedule(SETTLE_MS);
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [schedule]);
  useEffect(() => {
    if (list === firstList.current) return;
    schedule(Math.max(lastRead.current + REREAD_GAP_MS - performance.now(), 0));
  }, [list, schedule]);
  // Out of sight, the one that waits is put away; what is due is read once the panel is seen again.
  useEffect(() => {
    if (!visible) {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    } else if (due.current) schedule(0);
  }, [visible, schedule]);
}
