import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { useToast } from '../../hooks/useToast';
import { isGlobalPagePath } from '../../paths';
import { sendWithoutView } from '../chat/sendWithoutView';
import { useOpenThread } from '../frame/next/useOpenThread';
import type { ThreadDetail } from './threadTypes';

/**
 * For what a conversation of a thread was started from, which may be gone by the time it is made. `show` is called if it
 * is still there, with whether the person is looking at it; the first message goes out either way.
 */
export function useConversationMade(isVisible: boolean) {
  const { t } = useTranslation('workspace');
  const { t: tChat } = useTranslation('chat');
  const { showToast } = useToast();
  const openThread = useOpenThread();
  const { pathname } = useLocation();
  // Read when the answer comes, which may be long after the send.
  const shown = useRef(isVisible);
  shown.current = isVisible && !isGlobalPagePath(pathname);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  return async (thread: Pick<ThreadDetail, 'id' | 'title'>, sessionId: number, show: (seen: boolean) => void): Promise<void> => {
    const closed = !mounted.current;
    const seen = !closed && shown.current;
    // No view of the conversation may be drawn to send its first message. Asked before `show`: a view drawn by it takes
    // over the sending, under the same ID.
    const sending = seen ? null : sendWithoutView(sessionId, tChat);
    if (!closed) show(seen);
    if (!sending) return;
    const sent = await sending;
    if (!closed && sent) return;
    showToast(t(sent ? 'thread.conversationMade' : 'thread.conversationNotSent'), {
      error: !sent,
      action: { label: t('newThread.open'), onClick: () => openThread({ threadId: thread.id, sessionId, title: thread.title, focus: true }) },
    });
  };
}
