import { useState } from 'react';
import { callApiWithStatus } from '../../../api/contractClient';
import { refusalOf } from '../../chat/sessionErrors';
import { appendOlder, mergeHistory, type History } from './mergeHistory';
import { useSectionRead } from './useThreadActivity';

const PAGE_SIZE = '50';

export function useActivityHistory(threadId: number, isVisible: boolean) {
  const params = { id: String(threadId) };
  const newest = useSectionRead<History>(params.id, isVisible,
    () => callApiWithStatus('GET /api/threads/:id/activity', { params, query: { limit: PAGE_SIZE } }), { poll: true });
  const [held, setHeld] = useState<{ seq: number; history: History | null }>({ seq: 0, history: null });
  if (newest.data && newest.dataSeq !== held.seq) setHeld({ seq: newest.dataSeq, history: mergeHistory(held.history, newest.data) });
  const [older, setOlder] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });

  const loadOlder = async () => {
    const cursor = held.history?.next;
    if (!cursor || older.loading) return;
    setOlder({ loading: true, error: null });
    try {
      const { status, body } = await callApiWithStatus('GET /api/threads/:id/activity', { params, query: { limit: PAGE_SIZE, before: cursor } });
      if (status !== 200) {
        setOlder({ loading: false, error: refusalOf(body)?.error ?? `HTTP ${status}` });
        return;
      }
      // Not after the history started over meanwhile: the page would leave a hole behind it.
      setHeld((current) => (current.history?.next === cursor ? { ...current, history: appendOlder(current.history, body as History) } : current));
      setOlder({ loading: false, error: null });
    } catch (err) {
      setOlder({ loading: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  return { history: held.history, error: newest.error?.error ?? null, refresh: newest.refresh, request: newest.request, older, loadOlder };
}
