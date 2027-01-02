import { useEffect, useMemo, useRef } from 'react';
import type { ThreadMarks } from '@azito/contract';
import { callApiWithStatus } from '../../api/contractClient';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { useOptionalActionStore } from '../actions/useWaitingItems';
import type { ThreadMarksValue } from '../chat/marks/threadMarksContext';
import type { TabSet } from '../frame/next/tabs/useNextTabs';
import { useOpenThread } from '../frame/next/useOpenThread';
import { useSectionRead } from './activity/useThreadActivity';

interface ThreadMarksOptions {
  threadId: number;
  isVisible: boolean;
  /** A `read` device asks for nothing: titles may carry what someone outside wrote. */
  readOnly: boolean;
  archived: boolean;
  tabs: Pick<TabSet, 'offer' | 'select'>;
}

const NONE: ThreadMarks = { actions: [], subthreads: [] };
export const RETRY_MS = 3_000;

/** What the conversations of a thread made, read again when the hub says so, and the ways to it. */
export function useThreadMarks({ threadId, isVisible, readOnly, archived, tabs }: ThreadMarksOptions): ThreadMarksValue {
  const { data, error, request } = useSectionRead<ThreadMarks>(
    `marks:${threadId}:${readOnly}`,
    isVisible,
    () => (readOnly
      ? Promise.resolve({ status: 200, body: NONE })
      : callApiWithStatus('GET /api/threads/:id/marks', { params: { id: String(threadId) } })),
    { poll: false, idle: readOnly },
  );
  // The marks are an aid: a read that fails is made once more, and after that nothing is said over the conversation.
  const retried = useRef(false);
  useEffect(() => {
    if (!error) {
      retried.current = false;
      return undefined;
    }
    if (retried.current) return undefined;
    const timer = setTimeout(() => {
      retried.current = true;
      request();
    }, RETRY_MS);
    return () => clearTimeout(timer);
  }, [error, request]);
  useNotificationChannel({
    onActionUpdated: (action) => { if (action.threadId === threadId) request(); },
    // The thread itself (a sub-thread made), and a sub-thread that has a mark (renamed, put away).
    onThreadUpdated: (id) => { if (id === threadId || data?.subthreads.some((mark) => mark.threadId === id)) request(); },
  });

  const store = useOptionalActionStore();
  const narrow = useIsMobile();
  const openThread = useOpenThread();
  // Read when a mark is pressed: the rows are not drawn again for another tab set.
  const latest = useRef({ store, narrow, tabs, archived, openThread });
  latest.current = { store, narrow, tabs, archived, openThread };
  const ways = useMemo((): Pick<ThreadMarksValue, 'openAction' | 'openThread'> => ({
    openAction: (list, mark) => {
      const { tabs: set, narrow: isPhone, store: actions, archived: putAway } = latest.current;
      set.offer('thread-actions', { threadId, list }, `conversations:${threadId}`, !isPhone);
      set.select(`thread-actions:${threadId}:${list}`);
      const item = { source: 'action', id: String(mark.id) };
      // What is over, or of an archived thread, is not in the list: its detail is shown all the same.
      if (mark.state !== 'open' || putAway) actions?.requestDetail(item, threadId, list);
      else actions?.requestOpen(item, threadId, list);
    },
    openThread: (id, title) => latest.current.openThread({ threadId: id, title, focus: true }),
  }), [threadId]);

  return useMemo(() => ({ marks: data, ...ways }), [data, ways]);
}
