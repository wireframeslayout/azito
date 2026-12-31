import { useCallback, useEffect, useRef } from 'react';

/** Notices that come in a row are read for once, no more often than this. */
export const AUTOMATION_RELOAD_MS = 1000;

/**
 * Reads again after a notice. Not put off by further ones, so the last is always followed by a read; while unseen it is
 * only noted, and read once when seen again.
 */
export function useSeenReload(refresh: () => number, isVisible: boolean): () => void {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const missed = useRef(false);
  const visible = useRef(isVisible);
  visible.current = isVisible;
  const reload = useCallback(() => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      if (visible.current) refresh();
      else missed.current = true;
    }, AUTOMATION_RELOAD_MS);
  }, [refresh]);
  useEffect(() => () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  }, [reload]);
  useEffect(() => {
    if (!isVisible || !missed.current) return;
    missed.current = false;
    refresh();
  }, [isVisible]);
  return reload;
}
