import { useEffect, useRef, useState } from 'react';
import { callApiWithStatus } from '../../api/contractClient';
import type { InputCandidate } from './suggestWords';

export type InputCandidatesTarget = { sessionId: number } | { windowId: number };

export interface InputCandidatesView {
  status: 'loading' | 'ready' | 'unavailable';
  candidates: InputCandidate[];
  reload: () => void;
}

interface LoadedCandidates {
  key: string;
  status: 'loading' | 'ready' | 'unavailable';
  candidates: InputCandidate[];
}

function targetOf(target: InputCandidatesTarget | undefined): { key: string; kind: 'sessionId' | 'windowId' | null; id: number | null } {
  if (!target) return { key: 'none', kind: null, id: null };
  if ('sessionId' in target) return { key: `session:${target.sessionId}`, kind: 'sessionId', id: target.sessionId };
  return { key: `window:${target.windowId}`, kind: 'windowId', id: target.windowId };
}

function initialState(key: string, kind: 'sessionId' | 'windowId' | null): LoadedCandidates {
  return { key, status: kind === null ? 'ready' : 'loading', candidates: [] };
}

/** Fetches the candidates once when the screen opens for a target, and again only when `reload` asks. */
export function useInputCandidates(target: InputCandidatesTarget | undefined): InputCandidatesView {
  const { key: targetKey, kind, id } = targetOf(target);
  const [state, setState] = useState<LoadedCandidates>(() => initialState(targetKey, kind));
  const [reloadCount, setReloadCount] = useState(0);
  const [reloadKey, setReloadKey] = useState(targetKey);
  if (reloadKey !== targetKey) {
    setReloadKey(targetKey);
    if (reloadCount !== 0) setReloadCount(0);
  }
  if (state.key !== targetKey) {
    setState(initialState(targetKey, kind));
  }
  const seqRef = useRef(0);

  useEffect(() => {
    if (kind === null || id === null) return;
    const seq = ++seqRef.current;
    const controller = new AbortController();
    setState({ key: targetKey, status: 'loading', candidates: [] });
    const base = kind === 'sessionId' ? { sessionId: String(id) } : { windowId: String(id) };
    const query = reloadCount > 0 ? { ...base, refresh: 'true' as const } : base;
    void callApiWithStatus('GET /api/input-candidates', { query }, { signal: controller.signal }).then(
      (result) => {
        if (seqRef.current !== seq) return;
        if (result.status === 200 && (result.body.state === 'ready' || result.body.state === 'unavailable')) {
          setState({ key: targetKey, status: result.body.state, candidates: result.body.candidates });
          return;
        }
        setState({ key: targetKey, status: 'unavailable', candidates: [] });
      },
      () => {
        if (seqRef.current !== seq || controller.signal.aborted) return;
        setState({ key: targetKey, status: 'unavailable', candidates: [] });
      },
    );
    return () => {
      seqRef.current += 1;
      controller.abort();
    };
  }, [targetKey, kind, id, reloadCount]);

  const reload = () => setReloadCount((count) => count + 1);
  return { status: state.status, candidates: state.candidates, reload };
}
