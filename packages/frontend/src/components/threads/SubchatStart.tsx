import { useContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { useToast } from '../../hooks/useToast';
import { isGlobalPagePath } from '../../paths';
import type { MadeConversation } from '../chat/createSession';
import { sendWithoutView } from '../chat/sendWithoutView';
import { focusWhenUsable } from '../frame/next/tabs/focusWhenUsable';
import { useOpenThread } from '../frame/next/useOpenThread';
import { Button, EmptyState } from '../ui';
import { ThreadContext } from './threadChatContext';
import ThreadComposer from './ThreadComposer';
import { adoptFirstDraft, subchatDraftKey } from './threadDrafts';

interface SubchatStartProps {
  isVisible: boolean;
  close: () => void;
  /** The conversation is made and this tab is still there; `seen`: the person is looking at it. */
  onMade: (conversation: { projectId: number; sessionId: number }, title: string | null, seen: boolean) => void;
}

/** The tab in which another conversation of the thread is started, beside what is there. */
export default function SubchatStart({ isVisible, close, onMade }: SubchatStartProps) {
  const { t } = useTranslation('workspace');
  const { t: tChat } = useTranslation('chat');
  const context = useContext(ThreadContext);
  if (!context) throw new Error('A new-chat tab outside a thread');
  const { thread, gone, refresh } = context;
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
  // Once, and before the form reads its draft.
  useState(() => { if (!gone && thread.archivedAt === null) adoptFirstDraft(thread); });

  const closeButton = <Button size="sm" onClick={close}>{t('frame.next.tabs.closeTab')}</Button>;
  if (gone) return <EmptyState title={t('thread.notFound')} action={closeButton} />;
  if (thread.archivedAt !== null) return <EmptyState title={t('thread.archivedThread')} action={closeButton} />;

  const created = async (session: MadeConversation, title: string | null, projectId: number) => {
    refresh();
    const closed = !mounted.current;
    const seen = !closed && shown.current;
    // No view of the conversation is drawn to send its first message. Asked before the tab is replaced: the view that
    // may be drawn then takes over the sending, under the same ID.
    const sending = seen ? null : sendWithoutView(session.id, tChat);
    if (!closed) onMade({ projectId, sessionId: session.id }, title, seen);
    if (!sending) return;
    const sent = await sending;
    if (!closed && sent) return;
    showToast(t(sent ? 'thread.subchatMade' : 'thread.subchatNotSent'), {
      error: !sent,
      action: { label: t('newThread.open'), onClick: () => openThread({ threadId: thread.id, sessionId: session.id, title: thread.title, focus: true }) },
    });
  };

  const cancel = () => {
    close();
    // The keyboard was in the form: once that is gone (and with it, maybe, the row its "+" is in), back to "+".
    requestAnimationFrame(() => focusWhenUsable(() => document.querySelector<HTMLElement>(`[data-thread-plus="${thread.id}"]`)));
  };

  return (
    <div className="thread-subchat thread-compose">
      <ThreadComposer
        thread={thread}
        draftKey={subchatDraftKey(thread.id)}
        onCreated={(session, title, projectId) => void created(session, title, projectId)}
        onCancel={cancel}
      />
    </div>
  );
}
