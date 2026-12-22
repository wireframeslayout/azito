import { useEffect, useRef } from 'react';
import { useNotificationChannel } from './useNotificationChannel';
import { useWorkspaceCatalog } from './useWorkspaceCatalog';

/** `sessions:updated` arrives in bursts (hooks, renames); one reload per interval picks them all up. */
const SESSIONS_REFRESH_DELAY_MS = 1_000;

/**
 * Keeps the catalog current while the caller is on screen: reloads it on mount and on `sessions:updated`, the only
 * notice of a window rename. Pane and window switches send it too, so nothing reloads while no one is looking.
 */
export function useFreshWorkspaceCatalog(): void {
  const { refresh } = useWorkspaceCatalog();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    void refresh();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [refresh]);
  useNotificationChannel({
    onSessionsUpdated: () => {
      timer.current ??= setTimeout(() => { timer.current = null; void refresh(); }, SESSIONS_REFRESH_DELAY_MS);
    },
  });
}
