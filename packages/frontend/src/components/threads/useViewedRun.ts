import { useEffect, useSyncExternalStore } from 'react';
import { callApiWithStatus } from '../../api/contractClient';
import { useLoaded } from '../../hooks/useLoaded';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { useSeenReload } from '../automations/useSeenReload';
import type { ThreadSummary } from '../../hooks/useThreads';
import type { ThreadDetail } from './threadTypes';

const onShownChanged = (listener: () => void): (() => void) => {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};
const isShown = (): boolean => document.visibilityState !== 'hidden';

/**
 * The run of an automation that is being looked at while the list of threads does not hold it (the hub leaves out those
 * that are over): read by itself, to stand under its automation. Null for any other thread.
 */
export function useViewedRun(threadId: number | null, threads: readonly ThreadSummary[], loaded: boolean): ThreadSummary | null {
  const missing = loaded && threadId !== null && !threads.some((thread) => thread.id === threadId) ? threadId : null;
  const { data, refresh } = useLoaded<ThreadDetail | null>(`viewed-run:${missing}`, async () => (missing === null
    ? { status: 200, body: null }
    : callApiWithStatus('GET /api/threads/:id', { params: { id: String(missing) } })));
  const reload = useSeenReload(refresh, useSyncExternalStore(onShownChanged, isShown));
  useNotificationChannel({
    onThreadUpdated: (id) => { if (id === missing) reload(); },
    onConnected: reload,
  });
  // Read again when the list is: what is said of it there no longer is not.
  useEffect(() => { if (missing !== null) reload(); }, [threads]);
  const ofAutomation = data?.archivedAt === null && threads.some((thread) => thread.id === data.parentId && thread.automation);
  return missing !== null && ofAutomation && data.id === missing ? data : null;
}
