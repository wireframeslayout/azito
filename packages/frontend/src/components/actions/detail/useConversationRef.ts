import { useEffect, useState } from 'react';
import { callApiWithStatus } from '../../../api/contractClient';
import { useNotificationChannel } from '../../../hooks/useNotificationChannel';

/** The conversation that asked, as it is named and opened. */
export interface ConversationRef {
  id: number;
  number: number;
  projectId: number;
  title: string | null;
  archivedAt: string | null;
}

/** `failed` when it cannot be read; null while it is read, or when nothing asked. */
export function useConversationRef(sessionId: number | null): ConversationRef | 'failed' | null {
  const [read, setRead] = useState<{ id: number; value: ConversationRef | 'failed' } | null>(null);
  const [changes, setChanges] = useState(0);
  // Archived or brought back while it is shown.
  useNotificationChannel({ onAgentSessionUpdated: (id) => { if (id === sessionId) setChanges((count) => count + 1); } });
  useEffect(() => {
    if (sessionId === null) return;
    let live = true;
    const settle = (value: ConversationRef | 'failed') => { if (live) setRead({ id: sessionId, value }); };
    callApiWithStatus('GET /api/sessions/:id', { params: { id: String(sessionId) } }).then(
      ({ status, body }) => settle(status === 200 ? (body as { session: ConversationRef }).session : 'failed'),
      () => settle('failed'),
    );
    return () => { live = false; };
  }, [sessionId, changes]);
  return read && read.id === sessionId ? read.value : null;
}
