import { callApiWithStatus } from '../../../api/contractClient';
import { useNotificationChannel } from '../../../hooks/useNotificationChannel';
import { useSectionRead } from '../../threads/activity/useThreadActivity';

/** The conversation that asked, as it is named and opened. */
export interface ConversationRef {
  id: number;
  number: number;
  projectId: number;
  title: string | null;
  archivedAt: string | null;
}

/** `failed` when it cannot be read; null while it is read, or when nothing asked. */
/** `visible`: whether who reads it is on screen; what changes while it is not is read once when it is again. */
export function useConversationRef(sessionId: number | null, visible: boolean): ConversationRef | 'failed' | null {
  const { data, error, request } = useSectionRead<{ session: ConversationRef | null }>(
    `conversation:${sessionId}`,
    visible,
    () => (sessionId === null
      ? Promise.resolve({ status: 200, body: { session: null } })
      : callApiWithStatus('GET /api/sessions/:id', { params: { id: String(sessionId) } })),
    { poll: false },
  );
  // Archived or brought back while it is shown.
  useNotificationChannel({ onAgentSessionUpdated: (id) => { if (id === sessionId) request(); } });
  if (data) return data.session;
  return error ? 'failed' : null;
}
