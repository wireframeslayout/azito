import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { RouteResponse } from '@azito/contract';
import { callApiWithStatus } from '../api/contractClient';
import { ClientRefusedError } from '../api/operatorRequired';
import { PROJECTS_CHANGED_EVENT } from '../lib/projectsChanged';
import { withRequestTimeout } from '../lib/requestTimeout';
import { useIsReadOnly } from './useAuthSelf';
import { RETRY_DELAYS_MS } from './useChatSessions';
import { useNotificationChannel } from './useNotificationChannel';

export type ThreadSummary = RouteResponse<'GET /api/threads'>['threads'][number];

export const PAGE_SIZE = 500;
/** Notices come without a pause while an agent works: the list is not read more often than this. */
export const MIN_READ_INTERVAL_MS = 1_000;
export const READ_EVERY_MS = 60_000;

interface Listing {
  threads: ThreadSummary[];
  /** False when the pages did not add up to the total: something that is missing may still exist. */
  complete: boolean;
}

interface Failure {
  error: string;
  /** This device may not read the list: it is not tried again on its own. */
  refused: boolean;
}

interface ThreadList extends Listing {
  /** True once the list has been read. */
  loaded: boolean;
  /** The list shown is from before a read that failed. */
  stale: boolean;
  /** Why the last read failed; null when it did not. */
  error: string | null;
  refresh: () => void;
}

const EMPTY: ThreadList = { threads: [], complete: false, loaded: false, stale: false, error: null, refresh: () => {} };
const ThreadsContext = createContext<ThreadList>(EMPTY);

/**
 * Every page once, without a thread twice (the order may change between two pages). Null when given up: the read was
 * cancelled, or the browser tab is hidden before the next page.
 */
async function readPages(cancel: AbortSignal): Promise<Listing | Failure | null> {
  const byId = new Map<number, ThreadSummary>();
  let total = 0;
  for (let offset = 0; offset === 0 || offset < total; offset += PAGE_SIZE) {
    if (cancel.aborted || document.visibilityState === 'hidden') return null;
    const { status, body } = await withRequestTimeout((signal) => callApiWithStatus(
      'GET /api/threads', { query: { limit: String(PAGE_SIZE), offset: String(offset) } }, { signal },
    ), cancel);
    if (status !== 200 || !('threads' in body)) {
      return { error: 'error' in body ? String(body.error) : `HTTP ${status}`, refused: status === 401 || status === 403 };
    }
    for (const thread of body.threads) byId.set(thread.id, thread);
    total = body.total;
  }
  return { threads: [...byId.values()], complete: byId.size >= total };
}

async function readThreads(cancel: AbortSignal): Promise<Listing | Failure | null> {
  try {
    const first = await readPages(cancel);
    return first === null || 'error' in first || first.complete ? first : await readPages(cancel);
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), refused: err instanceof ClientRefusedError };
  }
}

/**
 * Keeps the list read while `active`: one read at a time, at least `MIN_READ_INTERVAL_MS` apart, and always one after the
 * last thing that asked for it. Nothing is read in a hidden browser tab; it is read when the tab is seen again.
 */
function startReading(take: (result: Listing | Failure) => void): { request: () => void; stop: () => void } {
  let stopped = false;
  /** Cancels the read under way. */
  let cancel = new AbortController();
  let reading = false;
  let asked = false;
  let failures = 0;
  let readAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delay: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), delay);
  };
  const request = () => {
    if (reading) asked = true;
    else if (document.visibilityState !== 'hidden') schedule(Math.max(0, readAt + MIN_READ_INTERVAL_MS - Date.now()));
  };
  const run = async () => {
    if (document.visibilityState === 'hidden') return;
    reading = true;
    asked = false;
    cancel = new AbortController();
    const result = await readThreads(cancel.signal);
    reading = false;
    readAt = Date.now();
    if (stopped) return;
    // Given up in a hidden tab: asked for again when the tab is seen.
    if (cancel.signal.aborted || result === null) {
      if (asked) request();
      return;
    }
    take(result);
    const failed = 'error' in result;
    if (!failed) failures = 0;
    if (asked) request();
    else if (failed && !result.refused) schedule(RETRY_DELAYS_MS[Math.min(failures++, RETRY_DELAYS_MS.length - 1)]);
  };

  const visibilityChanged = () => {
    if (document.visibilityState === 'hidden') cancel.abort();
    else request();
  };
  document.addEventListener('visibilitychange', visibilityChanged);
  window.addEventListener(PROJECTS_CHANGED_EVENT, request);
  const every = setInterval(request, READ_EVERY_MS);
  request();
  return {
    request,
    stop: () => {
      stopped = true;
      cancel.abort();
      clearTimeout(timer);
      clearInterval(every);
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener(PROJECTS_CHANGED_EVENT, request);
    },
  };
}

/**
 * The threads of every project, subthreads included. Read only while `enabled` (the new screen) and never by a `read`
 * device. Always rendered: the tree under it must not change with the screen that is chosen.
 */
export function ThreadsProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  const readOnly = useIsReadOnly();
  const active = enabled && !readOnly;
  const [state, setState] = useState<Omit<ThreadList, 'refresh' | 'stale'>>(EMPTY);
  const request = useRef(() => {});

  useEffect(() => {
    if (!active) return;
    const reader = startReading((result) => setState((previous) => ('error' in result
      ? { ...previous, error: result.error }
      : { ...result, loaded: true, error: null })));
    request.current = reader.request;
    return () => {
      request.current = () => {};
      reader.stop();
    };
  }, [active]);

  const refresh = useCallback(() => request.current(), []);
  useNotificationChannel({
    onThreadUpdated: refresh,
    onAutomationPaused: refresh,
    onActionUpdated: refresh,
    onAgentSessionUpdated: refresh,
    onTaskStatus: refresh,
    onConnected: refresh,
  });

  const value = active ? { ...state, stale: state.loaded && state.error !== null, refresh } : EMPTY;
  return <ThreadsContext.Provider value={value}>{children}</ThreadsContext.Provider>;
}

export function useThreads(): ThreadList {
  return useContext(ThreadsContext);
}
