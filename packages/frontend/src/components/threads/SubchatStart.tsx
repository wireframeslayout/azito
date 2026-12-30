import { useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MadeConversation } from '../chat/createSession';
import { focusWhenUsable } from '../frame/next/tabs/focusWhenUsable';
import { Button, EmptyState } from '../ui';
import { ThreadContext } from './threadChatContext';
import ThreadComposer from './ThreadComposer';
import { adoptFirstDraft, subchatDraftKey } from './threadDrafts';
import { useConversationMade } from './useConversationMade';

interface SubchatStartProps {
  isVisible: boolean;
  close: () => void;
  /** The conversation is made and this tab is still there; `seen`: the person is looking at it. */
  onMade: (conversation: { projectId: number; sessionId: number }, title: string | null, seen: boolean) => void;
}

/** The tab in which another conversation of the thread is started, beside what is there. */
export default function SubchatStart({ isVisible, close, onMade }: SubchatStartProps) {
  const { t } = useTranslation('workspace');
  const context = useContext(ThreadContext);
  if (!context) throw new Error('A new-chat tab outside a thread');
  const { thread, gone, refresh } = context;
  const made = useConversationMade(isVisible);
  // Once, and before the form reads its draft.
  useState(() => { if (!gone && thread.archivedAt === null) adoptFirstDraft(thread); });

  const closeButton = <Button size="sm" onClick={close}>{t('frame.next.tabs.closeTab')}</Button>;
  if (gone) return <EmptyState title={t('thread.notFound')} action={closeButton} />;
  if (thread.archivedAt !== null) return <EmptyState title={t('thread.archivedThread')} action={closeButton} />;

  const created = (session: MadeConversation, title: string | null, projectId: number) => {
    refresh();
    void made(thread, session.id, (seen) => onMade({ projectId, sessionId: session.id }, title, seen));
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
        onCreated={created}
        onCancel={cancel}
      />
    </div>
  );
}
