import { useCallback, useEffect, useRef } from 'react';
import { callApiWithStatus } from '../../api/contractClient';
import { useChatSessions } from '../../hooks/useChatSessions';
import { useLoaded, type Loaded } from '../../hooks/useLoaded';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import type { ThreadDetail } from './threadTypes';

/** Notices that come in a row are read for once. */
export const RELOAD_DELAY_MS = 200;
/** The least time between two reads notices ask for, as long as a batch's sub-threads keep sending them. */
const RELOAD_GAP_MS = 1_000;

/** A thread with its conversations, read again when the hub says something of it changed. */
export function useThreadDetail(threadId: number): Loaded<ThreadDetail> {
  const detail = useLoaded<ThreadDetail>(String(threadId), () => callApiWithStatus('GET /api/threads/:id', { params: { id: String(threadId) } }));
  const chats = useChatSessions();
  const { data, refresh } = detail;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reloadedAt = useRef(0);
  // Not put off by further notices: a conversation at work sends them without a pause.
  const reload = useCallback(() => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      reloadedAt.current = Date.now();
      refresh();
    }, Math.max(RELOAD_DELAY_MS, reloadedAt.current + RELOAD_GAP_MS - Date.now()));
  }, [refresh]);
  useEffect(() => () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  }, [reload]);

  const isOwn = (id: number) => id === threadId || data?.subthreads.some((sub) => sub.id === id);
  useNotificationChannel({
    onThreadUpdated: (id) => {
      if (isOwn(id) || id === data?.parent?.id) reload();
    },
    onActionUpdated: ({ threadId: id }) => { if (isOwn(id)) reload(); },
    onTaskStatus: ({ taskId }) => { if (taskId === threadId) reload(); },
    onAgentSessionUpdated: (id) => {
      const chat = chats.find((c) => c.id === id);
      // One that is not listed may be new here (a fork), or one of this thread's archived ones.
      if (!chat || chat.taskId === threadId || data?.conversationList.some((c) => c.id === id)) reload();
    },
    onConnected: reload,
  });
  return detail;
}
