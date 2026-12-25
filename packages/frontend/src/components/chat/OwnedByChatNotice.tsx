import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { OWNED_BY_CHAT_EVENT } from '../../lib/ownedByChat';
import { Button, Notice } from '../ui';
import type { SessionDetail } from './sessionTypes';

/** Shown across the app when something was refused because a chat holds the conversation: says so and opens that chat. */
export default function OwnedByChatNotice() {
  const { t } = useTranslation(['chat', 'common']);
  const { openChat } = useCrossProjectNavigation();
  const [sessionId, setSessionId] = useState<number | null>(null);

  useEffect(() => {
    const show = (event: Event) => setSessionId((event as CustomEvent<number>).detail);
    window.addEventListener(OWNED_BY_CHAT_EVENT, show);
    return () => window.removeEventListener(OWNED_BY_CHAT_EVENT, show);
  }, []);

  if (sessionId === null) return null;
  const open = async () => {
    const { status, body } = await callApiWithStatus('GET /api/sessions/:id', { params: { id: String(sessionId) } });
    if (status !== 200) return;
    const { session } = body as SessionDetail;
    setSessionId(null);
    openChat(session.projectId, session.id, session.title);
  };

  return (
    <Notice
      tone="warning"
      role="alert"
      style={{ margin: 'var(--space-2) var(--space-4)' }}
      action={(
        <div className="chat-owned-actions">
          <Button size="sm" variant="primary" onClick={() => void open()}>{t('openChat')}</Button>
          <Button size="sm" onClick={() => setSessionId(null)}>{t('common:actions.close')}</Button>
        </div>
      )}
    >
      {t('errors.conversation_owned_by_chat')}
    </Notice>
  );
}
