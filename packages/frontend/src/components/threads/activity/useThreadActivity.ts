import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgentActivity } from '../../../hooks/useAgentActivity';
import { useChatSessions } from '../../../hooks/useChatSessions';
import { useLoaded, type Loaded } from '../../../hooks/useLoaded';
import { useNotificationChannel } from '../../../hooks/useNotificationChannel';
import { chatSignals, markSources } from '../threadSignals';
import type { ActivityHost } from './threadActivityContext';

export const CHANGES_GAP_MS = 10_000;
/** The least time between two reads of a section that notices ask for. */
export const MIN_READ_GAP_MS = 1_000;
/** For what no notice says: references a run added, and proposals to the wiki. */
const POLL_MS = 60_000;
/** After this a read without an answer no longer holds the next one back, as in `useLoaded`. */
const GIVEN_UP_MS = 10_000;

type ActivityNotice = 'references' | 'note' | 'thread' | 'action' | 'task' | 'conversation';

interface SectionRead<T> extends Loaded<T> {
  /**
   * Reads again while the section is seen, `gapMs` or more after the last read and always once after the last call; once
   * when it is seen again otherwise.
   */
  request: () => void;
  /** The number of the read under way; 0 while there is none. */
  reading: number;
}

/**
 * What a section reads. It is also read again when the notices are connected again. With `poll` there is also what no
 * notice says: it is read on a timer, and each time the section comes back into view.
 */
export function useSectionRead<T>(
  key: string,
  isVisible: boolean,
  read: () => Promise<{ status: number; body: unknown }>,
  { poll, gapMs = MIN_READ_GAP_MS, idle = false }: { poll: boolean; gapMs?: number; idle?: boolean },
): SectionRead<T> {
  // With nothing to read yet, a notice leaves nothing to be read later.
  const nothing = useRef(idle);
  nothing.current = idle;
  const visible = useRef(isVisible);
  visible.current = isVisible;
  const stale = useRef(false);
  const asked = useRef(false);
  const flight = useRef<{ id: number; since: number } | null>(null);
  const reads = useRef(0);
  const readAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const givingUp = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  const [reading, setReading] = useState(0);
  const again = useRef(() => {});
  const loaded = useLoaded<T>(key, () => {
    const id = ++reads.current;
    flight.current = { id, since: Date.now() };
    readAt.current = Date.now();
    setReading(id);
    const readOnce = () => {
      if (!asked.current) return;
      asked.current = false;
      again.current();
    };
    clearTimeout(givingUp.current);
    // The answer may never come: what was asked for meanwhile does not wait for it.
    givingUp.current = setTimeout(readOnce, GIVEN_UP_MS);
    return read().finally(() => {
      if (flight.current?.id !== id || !alive.current) return;
      clearTimeout(givingUp.current);
      flight.current = null;
      readAt.current = Date.now();
      setReading(0);
      readOnce();
    });
  });
  const { refresh } = loaded;

  const request = useCallback(() => {
    if (nothing.current) return;
    // Not queued in `useLoaded`, which would read at once when the answer comes.
    if (flight.current && Date.now() - flight.current.since < GIVEN_UP_MS) {
      asked.current = true;
      return;
    }
    if (timer.current !== undefined) return;
    // Asked again when it starts: it may have been hidden while it waited.
    const start = () => {
      timer.current = undefined;
      if (visible.current && !document.hidden) refresh();
      else stale.current = true;
    };
    const wait = readAt.current + gapMs - Date.now();
    if (wait <= 0) start();
    else timer.current = setTimeout(start, wait);
  }, [refresh, gapMs]);
  again.current = request;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
      timer.current = undefined;
      clearTimeout(givingUp.current);
    };
  }, []);

  useEffect(() => {
    const seen = () => {
      if (!visible.current || document.hidden) {
        if (poll) stale.current = true;
        return;
      }
      if (!stale.current) return;
      stale.current = false;
      request();
    };
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [isVisible, request, poll]);

  useEffect(() => {
    if (!poll || !isVisible) return;
    const every = setInterval(() => { if (!document.hidden) request(); }, POLL_MS);
    return () => clearInterval(every);
  }, [poll, isVisible, request]);

  useNotificationChannel({ onConnected: request });
  return { ...loaded, request, reading };
}

/** The thread and its sub-threads. */
function familyOf({ threadId, detail }: ActivityHost): Set<number> {
  return new Set([threadId, ...(detail.data?.subthreads.map((sub) => sub.id) ?? [])]);
}

/** Calls `onNotice` for the notices of the asked kinds that are about this thread or one under it. */
export function useActivityNotices(host: ActivityHost, kinds: readonly ActivityNotice[], onNotice: () => void): void {
  const chats = useChatSessions();
  const family = familyOf(host);
  const heard = (kind: ActivityNotice, threadId?: number) => {
    if (kinds.includes(kind) && (threadId === undefined || family.has(threadId))) onNotice();
  };
  useNotificationChannel({
    onThreadReferencesUpdated: (id) => heard('references', id),
    onThreadNoteUpdated: (id) => heard('note', id),
    onThreadUpdated: (id) => heard('thread', id),
    onActionUpdated: ({ threadId }) => heard('action', threadId),
    onTaskStatus: ({ taskId }) => heard('task', taskId),
    onAgentSessionUpdated: (id) => {
      // One that is not listed may be new here (a fork), or archived. One of no thread is not this one's.
      const chat = chats.find((entry) => entry.id === id);
      if (chat?.taskId !== null) heard('conversation', chat?.taskId);
    },
  });
}

/** Calls `onEnded` when a conversation or a run of the thread's family stops being at work. Null `host`: no thread, never. */
export function useWorkEnded(host: ActivityHost | null, onEnded: () => void): void {
  const chats = useChatSessions();
  const { entries, finishedEntries } = useAgentActivity();
  const family = host ? familyOf(host) : new Set<number>();
  const sources = markSources(entries, finishedEntries);
  const data = host?.detail.data;
  const threads = data ? [data, ...data.subthreads] : [];
  const working = [
    ...chats.filter((chat) => chat.taskId !== null && family.has(chat.taskId) && chatSignals(chat, sources).working)
      .map((chat) => `chat:${chat.id}`),
    ...threads.filter((thread) => thread.run?.status === 'running' || thread.run?.status === 'in_progress')
      .map((thread) => `run:${thread.run!.id}`),
  ].sort().join(' ');
  const before = useRef(working);
  useEffect(() => {
    const now = new Set(working.split(' '));
    const ended = before.current !== '' && before.current.split(' ').some((id) => !now.has(id));
    before.current = working;
    if (ended) onEnded();
  }, [working, onEnded]);
}
