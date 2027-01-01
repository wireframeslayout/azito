import { useEffect } from 'react';
import { callApiWithStatus } from '../../api/contractClient';
import { useLoaded } from '../../hooks/useLoaded';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import type { ThreadSummary } from '../../hooks/useThreads';
import type { ThreadDetail } from './threadTypes';

/**
 * The run of an automation that is being looked at while the list of threads does not hold it (the hub leaves out those
 * that are over): read by itself, to stand under its automation. Null for any other thread.
 */
export function useViewedRun(threadId: number | null, threads: readonly ThreadSummary[], loaded: boolean): ThreadSummary | null {
  const missing = loaded && threadId !== null && !threads.some((thread) => thread.id === threadId) ? threadId : null;
  const { data, refresh } = useLoaded<ThreadDetail | null>(`viewed-run:${missing}`, async () => (missing === null
    ? { status: 200, body: null }
    : callApiWithStatus('GET /api/threads/:id', { params: { id: String(missing) } })));
  useNotificationChannel({
    onThreadUpdated: (id) => { if (id === missing) refresh(); },
    onConnected: refresh,
  });
  // Read again when the list is: what is said of it there no longer is not.
  useEffect(() => { if (missing !== null) refresh(); }, [threads]);
  const ofAutomation = data?.archivedAt === null && threads.some((thread) => thread.id === data.parentId && thread.automation);
  return missing !== null && ofAutomation && data.id === missing ? data : null;
}
