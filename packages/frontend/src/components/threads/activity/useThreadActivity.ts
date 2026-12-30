import { useCallback, useEffect, useRef } from 'react';
import { useAgentActivity } from '../../../hooks/useAgentActivity';
import { useChatSessions } from '../../../hooks/useChatSessions';
import { useNotificationChannel } from '../../../hooks/useNotificationChannel';
import { chatSignals, markSources } from '../threadSignals';
import type { ActivityHost } from './threadActivityContext';

export const CHANGES_GAP_MS = 10_000;
/** For what no notice says: references a run added, and proposals to the wiki. */
const POLL_MS = 60_000;

type ActivityNotice = 'references' | 'note' | 'thread' | 'action' | 'task' | 'conversation';

/**
 * The returned function reads again at once while the section is seen, and once when it is seen again otherwise. It is
 * also called when the notices are connected again. With `poll` there is also what no notice says: it is read on a timer,
 * and each time the section comes back into view.
 */
export function useSectionReload(isVisible: boolean, refresh: () => void, { poll }: { poll: boolean }): () => void {
  const visible = useRef(isVisible);
  visible.current = isVisible;
  const stale = useRef(false);
  const request = useCallback(() => {
    if (visible.current && !document.hidden) refresh();
    else stale.current = true;
  }, [refresh]);

  useEffect(() => {
    const seen = () => {
      if (!visible.current || document.hidden) {
        if (poll) stale.current = true;
        return;
      }
      if (!stale.current) return;
      stale.current = false;
      refresh();
    };
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [isVisible, refresh, poll]);

  useEffect(() => {
    if (!poll || !isVisible) return;
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [poll, isVisible, refresh]);

  useNotificationChannel({ onConnected: request });
  return request;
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

/** Calls `onEnded` when a conversation or a run of the thread's family stops being at work. */
export function useWorkEnded(host: ActivityHost, onEnded: () => void): void {
  const chats = useChatSessions();
  const { entries, finishedEntries } = useAgentActivity();
  const family = familyOf(host);
  const sources = markSources(entries, finishedEntries);
  const data = host.detail.data;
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

/** At most one call in `gapMs`, the first at once; what comes in between is made up for by one call at the end. */
export function useThrottled(run: () => void, gapMs: number): () => void {
  const latest = useRef(run);
  latest.current = run;
  // What is shown was just read.
  const last = useRef(Date.now());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  return useCallback(() => {
    if (timer.current !== undefined) return;
    const fire = () => {
      timer.current = undefined;
      last.current = Date.now();
      latest.current();
    };
    const wait = last.current + gapMs - Date.now();
    if (wait <= 0) fire();
    else timer.current = setTimeout(fire, wait);
  }, [gapMs]);
}
