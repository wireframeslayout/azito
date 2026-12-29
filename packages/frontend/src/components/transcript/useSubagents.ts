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
  /** Whether this conversation is currently visible. */
  isVisible?: boolean;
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
export function useSubagents({ fetchList, sessionId, enabled, isVisible = true, onParentChanged }: Options): Subagents {
  const [list, setList] = useState<{ sessionId: string; agents: Subagent[]; error: SubagentListError | null }>({ sessionId, agents: NONE, error: null });
  const [selectedId, select] = useState<string | null>(null);
  const readAgain = useRef<() => void>(() => {});
  const previousScope = useRef({ sessionId, enabled });
  const parentChanged = useRef(onParentChanged);
  parentChanged.current = onParentChanged;

  useEffect(() => {
    if (previousScope.current.sessionId !== sessionId || previousScope.current.enabled !== enabled) select(null);
    previousScope.current = { sessionId, enabled };
    if (!enabled || !isVisible) return;
    let reading = false;
    let asked = false;
    let stopped = false;
    // A list that could not be read leaves the last one, and the child being looked at, as they are.
    const failed = (reason: HostUnavailableReason | null) => setList((previous) => ({
      sessionId,
      agents: previous.sessionId === sessionId ? previous.agents : NONE,
      error: { reason },
    }));
    const take = ({ status, body }: Awaited<ReturnType<typeof fetchList>>) => {
      if (status !== 200 || 'error' in body) { failed('error' in body ? hostUnavailableReason(body.error) : null); return; }
      if (body.sessionId !== sessionId) { parentChanged.current(); return; }
      // The same list keeps its identity, so that nothing is drawn again for it.
      setList((previous) => (previous.sessionId === sessionId && previous.error === null && JSON.stringify(previous.agents) === JSON.stringify(body.subagents)
        ? previous : { sessionId, agents: body.subagents, error: null }));
      select((id) => (body.subagents.some((agent) => agent.id === id) ? id : null));
    };
    const read = async (): Promise<void> => {
      reading = true;
      try {
        const answer = await fetchList();
        if (!stopped) take(answer);
      } catch {
        if (!stopped) failed(null);
      }
      reading = false;
      if (asked && !stopped) {
        asked = false;
        void read();
      }
    };
    // One read at a time, however slow: the clock skips its turn, and what was asked for meanwhile is read once after.
    const readIfVisible = () => { if (!reading && document.visibilityState === 'visible') void read(); };
    readAgain.current = () => {
      if (reading) asked = true;
      else void read();
    };
    void read();
    const timer = setInterval(readIfVisible, REFRESH_MS);
    document.addEventListener('visibilitychange', readIfVisible);
    return () => {
      stopped = true;
      readAgain.current = () => {};
      clearInterval(timer);
      document.removeEventListener('visibilitychange', readIfVisible);
    };
  }, [fetchList, sessionId, enabled, isVisible]);

  const refresh = useCallback(() => readAgain.current(), []);

  const own = enabled && list.sessionId === sessionId;
  const agents = own ? list.agents : NONE;
  return { agents, error: own ? list.error : null, selected: agents.find((agent) => agent.id === selectedId) ?? null, select, refresh };
}
