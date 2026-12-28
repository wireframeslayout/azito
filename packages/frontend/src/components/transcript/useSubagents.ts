import { useCallback, useEffect, useRef, useState } from 'react';
import { hostUnavailableReason, type HostUnavailableReason } from './hostUnavailable';
import type { Subagent } from './subagents';

const REFRESH_MS = 5000;

export interface SubagentListError {
  reason: HostUnavailableReason | null;
}

interface Options {
  /** Must keep its identity while it names the same conversation. */
  fetchList: () => Promise<{ status: number; body: { sessionId: string; subagents: Subagent[] } | { error: string } }>;
  /** The conversation the screen shows: the list and the selection are its own. */
  sessionId: string;
  /** False where no list is shown (an earlier conversation of a chat). */
  enabled: boolean;
  /** The hub says the conversation is another one now. */
  onParentChanged: () => void;
}

export interface Subagents {
  agents: Subagent[];
  error: SubagentListError | null;
  selected: Subagent | null;
  select: (id: string | null) => void;
  refresh: () => void;
}

const NONE: Subagent[] = [];

/** The subagents of a conversation, read every few seconds, and the one being looked at. */
export function useSubagents({ fetchList, sessionId, enabled, onParentChanged }: Options): Subagents {
  const [list, setList] = useState<{ sessionId: string; agents: Subagent[]; error: SubagentListError | null }>({ sessionId, agents: NONE, error: null });
  const [selectedId, select] = useState<string | null>(null);
  const sequence = useRef(0);
  const parentChanged = useRef(onParentChanged);
  parentChanged.current = onParentChanged;

  const refresh = useCallback(() => {
    if (!enabled) return;
    const current = ++sequence.current;
    // A list that could not be read leaves the last one, and the child being looked at, as they are.
    const failed = (reason: HostUnavailableReason | null) => setList((previous) => ({
      sessionId,
      agents: previous.sessionId === sessionId ? previous.agents : NONE,
      error: { reason },
    }));
    fetchList()
      .then(({ status, body }) => {
        if (current !== sequence.current) return;
        if (status !== 200 || 'error' in body) { failed('error' in body ? hostUnavailableReason(body.error) : null); return; }
        if (body.sessionId !== sessionId) { parentChanged.current(); return; }
        // The same list keeps its identity, so that nothing is drawn again for it.
        setList((previous) => (previous.sessionId === sessionId && previous.error === null && JSON.stringify(previous.agents) === JSON.stringify(body.subagents)
          ? previous : { sessionId, agents: body.subagents, error: null }));
        select((id) => (body.subagents.some((agent) => agent.id === id) ? id : null));
      })
      .catch(() => { if (current === sequence.current) failed(null); });
  }, [fetchList, sessionId, enabled]);

  useEffect(() => {
    select(null);
    refresh();
    const readIfVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const timer = setInterval(readIfVisible, REFRESH_MS);
    document.addEventListener('visibilitychange', readIfVisible);
    return () => {
      sequence.current++;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', readIfVisible);
    };
  }, [refresh]);

  const own = enabled && list.sessionId === sessionId;
  const agents = own ? list.agents : NONE;
  return { agents, error: own ? list.error : null, selected: agents.find((agent) => agent.id === selectedId) ?? null, select, refresh };
}
