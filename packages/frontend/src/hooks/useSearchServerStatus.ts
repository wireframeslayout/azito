import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSessionListing, keepUnavailableKinds } from '../lib/fetchServerSessions';
import { withRequestTimeout } from '../lib/requestTimeout';
import type { Session, Window } from '../pages/workspace/types';
import { useNotificationChannel } from './useNotificationChannel';

interface ServerRequest { generation: number; inFlight: boolean; again: boolean }

/**
 * Session listings of the servers that hold `windows`. Every server is fetched when it first appears and on `retry`;
 * a `sessions:updated` notification fetches only its own server. Requests are tracked per server, so one busy server
 * never discards another's reply.
 */
export function useSearchServerStatus(windows: Window[]) {
  const [sessions, setSessions] = useState<Record<string, Session[]>>({});
  const [unavailableKinds, setUnavailableKinds] = useState<Record<string, string[]>>({});
  const [unreachable, setUnreachable] = useState<string[]>([]);
  const requests = useRef(new Map<string, ServerRequest>());
  const mounted = useRef(false);
  const serverKey = JSON.stringify([...new Set(windows.map(w => w.serverName))].sort());

  const load = useCallback((name: string) => {
    const request = requests.current.get(name) ?? { generation: 0, inFlight: false, again: false };
    requests.current.set(name, request);
    const generation = ++request.generation;
    request.inFlight = true;
    request.again = false;
    const settle = (apply: () => void) => {
      if (!mounted.current || requests.current.get(name) !== request || request.generation !== generation) return;
      request.inFlight = false;
      apply();
      if (request.again) load(name);
    };
    void withRequestTimeout(signal => fetchSessionListing(name, { signal })).then(
      listing => settle(() => {
        setSessions(previous => ({ ...previous, [name]: keepUnavailableKinds(previous[name], listing) }));
        setUnavailableKinds(previous => ({ ...previous, [name]: listing.unavailable.map(unavailable => unavailable.kind) }));
        setUnreachable(previous => previous.filter(value => value !== name));
      }),
      () => settle(() => setUnreachable(previous => [...new Set([...previous, name])])),
    );
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const names: string[] = JSON.parse(serverKey);
    for (const name of requests.current.keys()) if (!names.includes(name)) requests.current.delete(name);
    for (const name of names) if (!requests.current.has(name)) load(name);
  }, [serverKey, load]);

  useNotificationChannel({
    onSessionsUpdated: (serverName) => {
      const request = requests.current.get(serverName);
      if (!request) return;
      if (request.inFlight) request.again = true;
      else load(serverName);
    },
  });

  const names: string[] = JSON.parse(serverKey);
  const down = names.filter(name => unreachable.includes(name));
  const failed = names.filter(name => down.includes(name)
    || windows.some(w => w.serverName === name && unavailableKinds[name]?.includes(w.muxRef?.kind ?? 'tmux')));
  /** A retry supersedes whatever is in flight, including a request that never answers. */
  const retry = () => { for (const name of names) load(name); };
  return { sessions, failed, unreachable: down, retry };
}
