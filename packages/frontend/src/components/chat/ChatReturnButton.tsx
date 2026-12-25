import { useCallback, useEffect, useState } from 'react';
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
export default function ChatReturnButton({ windowId }: { windowId: number }) {
  const [session, setSession] = useState<ChatSession | null>(null);
  const read = useCallback(() => {
    callApiWithStatus('GET /api/sessions', { query: {} }).then(
      ({ status, body }) => setSession(status === 200 ? (body as ChatSession[]).find((s) => s.owner === 'cli' && s.windowId === windowId) ?? null : null),
      () => setSession(null),
    );
  }, [windowId]);
  useEffect(read, [read]);
  useNotificationChannel({ onAgentSessionUpdated: read });
  return session ? <Back session={session} refresh={read} /> : null;
}

function Back({ session, refresh }: { session: ChatSession; refresh: () => void }) {
  const { t } = useTranslation('chat');
  const { openChat } = useCrossProjectNavigation();
  const handoff = useHandoff(session, refresh, () => openChat(session.projectId, session.id, session.title));
  return (
    <span className="chat-return">
      <Button size="sm" variant="primary" onClick={() => void handoff.backToChat()} loading={handoff.busy}>{t('cli.back')}</Button>
      <HandoffRefusal handoff={handoff} />
      <ConversationChoice handoff={handoff} />
    </span>
  );
}
