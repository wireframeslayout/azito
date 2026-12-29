import { useCallback, useEffect, useRef, useState } from 'react';
import { refusalOf, type SessionRefusal } from '../components/chat/sessionErrors';

export interface Loaded<T> {
  data: T | null;
  error: SessionRefusal | null;
  loading: boolean;
  /** The number of the read `data` came from; 0 while there is none. */
  dataSeq: number;
  /** Returns the number of the read it starts: `dataSeq` reaches it once that read or a later one has brought data. */
  refresh: () => number;
}

interface State<T> {
  key: string;
  data: T | null;
  dataSeq: number;
  error: SessionRefusal | null;
}

/** Keeps what it has while it reads again; only the answer to the latest read counts. */
export function useLoaded<T>(key: string, read: () => Promise<{ status: number; body: unknown }>): Loaded<T> {
  const [state, setState] = useState<State<T>>({ key, data: null, dataSeq: 0, error: null });
  const [loading, setLoading] = useState(true);
  const sequence = useRef(0);
  const readRef = useRef(read);
  readRef.current = read;

  const refresh = useCallback(() => {
    const mine = ++sequence.current;
    const settle = (next: { data?: T; error: SessionRefusal | null }) => {
      if (mine !== sequence.current) return;
      setState((previous) => {
        const kept = previous.key === key ? previous : { data: null, dataSeq: 0 };
        const held = next.data === undefined ? kept : { data: next.data, dataSeq: mine };
        return { key, data: held.data, dataSeq: held.dataSeq, error: next.error };
      });
      setLoading(false);
    };
    readRef.current().then(
      ({ status, body }) => settle(status === 200 ? { data: body as T, error: null } : { error: refusalOf(body) ?? { error: `HTTP ${status}` } }),
      (err: unknown) => settle({ error: { error: err instanceof Error ? err.message : String(err) } }),
    );
    return mine;
  }, [key]);

  useEffect(() => {
    setLoading(true);
    refresh();
    return () => { sequence.current += 1; };
  }, [refresh]);

  const current = state.key === key ? state : { data: null, dataSeq: 0, error: null };
  return { data: current.data, dataSeq: current.dataSeq, error: current.error, loading: loading || state.key !== key, refresh };
}
