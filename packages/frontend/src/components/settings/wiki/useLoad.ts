import { useCallback, useEffect, useState } from 'react';
import { messageOf } from './wikiApi';

export interface Loaded<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * Loads when `key` changes. A reload keeps what is shown until the new answer is there, and when it fails; with `keep`, so
 * does a change of `key` (a list being narrowed, a view being brought up to date).
 */
export function useLoad<T>(load: () => Promise<T>, key: string, { keep = false }: { keep?: boolean } = {}): Loaded<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null }>({ key, data: null, error: null });
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((r) => r + 1), []);

  useEffect(() => {
    let cancelled = false;
    load().then(
      (data) => { if (!cancelled) setState({ key, data, error: null }); },
      (err: unknown) => {
        if (!cancelled) setState((old) => ({ key, data: keep || old.key === key ? old.data : null, error: messageOf(err) }));
      },
    );
    return () => { cancelled = true; };
    // `load` is made anew on every render; `key` says when it asks for something else.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, revision]);

  const current = state.key === key;
  return {
    data: current || keep ? state.data : null,
    error: current ? state.error : null,
    loading: !current || (state.data === null && state.error === null),
    reload,
  };
}
