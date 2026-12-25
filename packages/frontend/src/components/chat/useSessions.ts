import { useCallback, useEffect, useRef, useState } from 'react';
import { callApiWithStatus } from '../../api/contractClient';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { refusalOf, type SessionRefusal } from './sessionErrors';
import type { ChatSession, SessionDetail } from './sessionTypes';

interface Loaded<T> {
  data: T | null;
  error: SessionRefusal | null;
  loading: boolean;
  refresh: () => void;
}

/** Keeps what it has while it reads again; only the answer to the latest read counts. */
function useLoaded<T>(key: string, read: () => Promise<{ status: number; body: unknown }>): Loaded<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: SessionRefusal | null }>({ key, data: null, error: null });
  const [loading, setLoading] = useState(true);
  const sequence = useRef(0);
  const readRef = useRef(read);
  readRef.current = read;

  const refresh = useCallback(() => {
    const mine = ++sequence.current;
    const settle = (next: { data?: T; error: SessionRefusal | null }) => {
      if (mine !== sequence.current) return;
      setState((previous) => ({ key, data: next.data ?? (previous.key === key ? previous.data : null), error: next.error }));
      setLoading(false);
    };
    readRef.current().then(
      ({ status, body }) => settle(status === 200 ? { data: body as T, error: null } : { error: refusalOf(body) ?? { error: `HTTP ${status}` } }),
      (err: unknown) => settle({ error: { error: err instanceof Error ? err.message : String(err) } }),
    );
  }, [key]);

  useEffect(() => {
    setLoading(true);
    refresh();
    return () => { sequence.current += 1; };
  }, [refresh]);

  const current = state.key === key ? state : { data: null, error: null };
  return { data: current.data, error: current.error, loading: loading || state.key !== key, refresh };
}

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
