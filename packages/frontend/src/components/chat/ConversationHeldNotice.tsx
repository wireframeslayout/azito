import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { CONVERSATION_HELD_EVENT, type HeldConversation } from '../../lib/conversationHeld';
import { Button, Notice } from '../ui';
import type { SessionDetail } from './sessionTypes';

/** Shown across the app when something was refused because a chat or its CLI window holds the conversation: opens that one. */
export default function ConversationHeldNotice() {
  const { t } = useTranslation(['chat', 'common']);
  const { openChat, openTerminal } = useCrossProjectNavigation();
  const [held, setHeld] = useState<HeldConversation | null>(null);

  useEffect(() => {
    const show = (event: Event) => setHeld((event as CustomEvent<HeldConversation>).detail);
    window.addEventListener(CONVERSATION_HELD_EVENT, show);
    return () => window.removeEventListener(CONVERSATION_HELD_EVENT, show);
  }, []);

  if (held === null) return null;
  const open = async () => {
    const { status, body } = await callApiWithStatus('GET /api/sessions/:id', { params: { id: String(held.sessionId) } });
    if (status !== 200) return;
    const { session } = body as SessionDetail;
    setHeld(null);
    // A CLI window that is gone is reached through its chat, which offers to open it again.
    if (held.holder === 'cli' && session.windowId !== null) openTerminal({ serverName: session.serverName, target: '', windowId: session.windowId }, session.projectId);
    else openChat(session.projectId, session.id, session.title);
  };

  return (
    <Notice
      tone="warning"
      role="alert"
      style={{ margin: 'var(--space-2) var(--space-4)' }}
      action={(
        <div className="chat-owned-actions">
          <Button size="sm" variant="primary" onClick={() => void open()}>{t(held.holder === 'cli' ? 'cli.show' : 'openChat')}</Button>
          <Button size="sm" onClick={() => setHeld(null)}>{t('common:actions.close')}</Button>
        </div>
      )}
    >
      {t(`errors.conversation_held_${held.holder}`)}
    </Notice>
  );
}
