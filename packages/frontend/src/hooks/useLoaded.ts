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

/** A read under way. */
interface Flight {
  /** Something asked for another one meanwhile. */
  again: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/** After this a read that has not been answered no longer holds the next one back; its answer is still taken if it comes first. */
const SLOW_READ_MS = 10_000;

/**
 * Keeps what it has while it reads again. One read at a time: what is asked for meanwhile is read once more afterwards, so
 * that notices coming faster than the answers do not keep every answer from being taken. A read that is never answered (a
 * connection lost on the way) holds the others back for `SLOW_READ_MS` only. An answer older than the one shown is dropped.
 */
export function useLoaded<T>(key: string, read: () => Promise<{ status: number; body: unknown }>): Loaded<T> {
  const [state, setState] = useState<State<T>>({ key, data: null, dataSeq: 0, error: null });
  const [loading, setLoading] = useState(true);
  const sequence = useRef(0);
  const settled = useRef(0);
  /** Replaced when the key changes: the answers to what was read before are dropped. */
  const scope = useRef({});
  const flight = useRef<Flight | null>(null);
  const readRef = useRef(read);
  readRef.current = read;

  const refresh = useCallback(function start(): number {
    if (flight.current) {
      flight.current.again = true;
      return sequence.current + 1;
    }
    const mine = ++sequence.current;
    const startedIn = scope.current;
    const current: Flight = { again: false };
    flight.current = current;
    const release = () => {
      clearTimeout(current.timer);
      if (flight.current !== current) return;
      flight.current = null;
      if (current.again) start();
    };
    current.timer = setTimeout(release, SLOW_READ_MS);
    const settle = (next: { data?: T; error: SessionRefusal | null }) => {
      if (startedIn !== scope.current || mine < settled.current) return;
      settled.current = mine;
      setState((previous) => {
        const kept = previous.key === key ? previous : { data: null, dataSeq: 0 };
        const held = next.data === undefined ? kept : { data: next.data, dataSeq: mine };
        return { key, data: held.data, dataSeq: held.dataSeq, error: next.error };
      });
      setLoading(false);
      release();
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
    return () => {
      scope.current = {};
      clearTimeout(flight.current?.timer);
      flight.current = null;
    };
  }, [refresh]);

  const current = state.key === key ? state : { data: null, dataSeq: 0, error: null };
  return { data: current.data, dataSeq: current.dataSeq, error: current.error, loading: loading || state.key !== key, refresh };
}
