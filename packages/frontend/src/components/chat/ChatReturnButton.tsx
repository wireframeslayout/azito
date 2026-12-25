import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { Button } from '../ui';
import { ConversationChoice } from './ConversationChoice';
import HandoffRefusal from './HandoffRefusal';
import { useHandoff } from './useHandoff';
import type { ChatSession } from './sessionTypes';

/** In the header of a CLI window a chat was opened in: the way back to that chat. Nothing for any other window. */
export default function ChatReturnButton({ windowId, noticeSlot }: { windowId: number; noticeSlot: HTMLElement | null }) {
  const [session, setSession] = useState<ChatSession | null>(null);
  const read = useCallback(() => {
    callApiWithStatus('GET /api/sessions', { query: {} }).then(
      ({ status, body }) => setSession(status === 200 ? (body as ChatSession[]).find((s) => s.owner === 'cli' && s.windowId === windowId) ?? null : null),
      () => setSession(null),
    );
  }, [windowId]);
  useEffect(read, [read]);
  useNotificationChannel({ onAgentSessionUpdated: read, onConnected: read });
  return session ? <Back session={session} refresh={read} noticeSlot={noticeSlot} /> : null;
}

function Back({ session, refresh, noticeSlot }: { session: ChatSession; refresh: () => void; noticeSlot: HTMLElement | null }) {
  const { t } = useTranslation('chat');
  const { openChat } = useCrossProjectNavigation();
  const handoff = useHandoff(session, refresh, () => openChat(session.projectId, session.id, session.title));
  return (
    <span className="chat-return">
      <Button size="sm" variant="primary" onClick={() => void handoff.backToChat()} loading={handoff.busy}>{t('cli.back')}</Button>
      {noticeSlot && createPortal(<HandoffRefusal handoff={handoff} />, noticeSlot)}
      <ConversationChoice handoff={handoff} />
    </span>
  );
}
