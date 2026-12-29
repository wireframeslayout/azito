import { useCallback } from 'react';
import { callApiWithStatus } from '../../api/contractClient';
import { useLoaded, type Loaded } from '../../hooks/useLoaded';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import type { ChatSession, SessionDetail } from './sessionTypes';

export function useSessionList(projectId: number, archived: boolean): Loaded<ChatSession[]> {
  const list = useLoaded<ChatSession[]>(`${projectId}:${archived}`, () => callApiWithStatus('GET /api/sessions', {
    query: { projectId: String(projectId), archived: archived ? 'true' : 'false' },
  }));
  useNotificationChannel({ onAgentSessionUpdated: list.refresh, onConnected: list.refresh });
  return list;
}

export function useSessionDetail(sessionId: number): Loaded<SessionDetail> {
  const detail = useLoaded<SessionDetail>(String(sessionId), () => callApiWithStatus('GET /api/sessions/:id', { params: { id: String(sessionId) } }));
  const { refresh } = detail;
  useNotificationChannel({
    onAgentSessionUpdated: useCallback((id: number) => { if (id === sessionId) refresh(); }, [sessionId, refresh]),
    onConnected: refresh,
  });
  return detail;
}
