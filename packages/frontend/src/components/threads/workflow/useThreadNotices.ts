import { useCallback, useEffect, useRef } from 'react';
import { useNotificationChannel } from '../../../hooks/useNotificationChannel';

/** The least time between two reads that notices ask for. */
const NOTICE_GAP_MS = 1_000;

/**
 * Reads again when the hub says something of one of the threads changed. A read is not put off by further notices, so the
 * last one is always followed by a read; none is made while the page is not seen, and one is made when it is again.
 */
export function useThreadNotices(isWatched: (threadId: number) => boolean, read: () => void): void {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const due = useRef(false);
  const readRef = useRef(read);
  readRef.current = read;
  const soon = useCallback(() => {
    if (document.hidden) {
      due.current = true;
      return;
    }
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      readRef.current();
    }, NOTICE_GAP_MS);
  }, []);
  useEffect(() => {
    const seen = () => {
      if (document.hidden || !due.current) return;
      due.current = false;
      soon();
    };
    document.addEventListener('visibilitychange', seen);
    return () => {
      document.removeEventListener('visibilitychange', seen);
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [soon]);
  useNotificationChannel({
    onThreadUpdated: (id) => { if (isWatched(id)) soon(); },
    onTaskStatus: ({ taskId }) => { if (isWatched(taskId)) soon(); },
    onConnected: soon,
  });
}
