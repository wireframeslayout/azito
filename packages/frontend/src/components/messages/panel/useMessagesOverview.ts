import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { callApiWithStatus } from '../../../api/contractClient';
import { latestOnly } from './latestOnly';
import type { MessagesOverview } from './types';
import { withTimeout } from './withTimeout';

const INTERVAL_MS = 10_000;

interface Read {
  number: string | null;
  data: MessagesOverview | null;
  /** `unsupported`: the hub has no overview, so nothing of this is offered. */
  status: 'loading' | 'ready' | 'unsupported' | 'failed';
  /** A later read failed: what is shown is what was read before. */
  stale: boolean;
}

/** What one read answered, for who asked for it. */
export type OverviewAnswer = { data: MessagesOverview } | { error: string; unsupported: boolean };

const unread = (number: string | null): Read => ({ number, data: null, status: 'loading', stale: false });

function startOfToday(): string {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  return day.toISOString();
}

async function ask(number: string): Promise<OverviewAnswer> {
  try {
    const query = { number, since: startOfToday() };
    const answer = await withTimeout((signal) => callApiWithStatus('GET /api/messages/overview', { query }, { signal }));
    if (answer.status === 200) return { data: answer.body as MessagesOverview };
    // An answer that is not the hub's JSON has no sentence of its own.
    const sentence = (answer.body as { error?: string } | null)?.error;
    return { error: sentence ?? `HTTP ${answer.status}`, unsupported: answer.status === 404 };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), unsupported: false };
  }
}

const isHidden = () => document.visibilityState === 'hidden';

/**
 * The messages of one conversation: read on opening it, when `changeSignal` changes (no more often than every 10 seconds),
 * every 10 seconds while the list is open, and again while it was never read. One request at a time, and nothing is read
 * on its own while the page is hidden.
 */
export function useMessagesOverview(number: string | null, changeSignal: string | null, open: boolean) {
  const [read, setRead] = useState<Read>(() => unread(number));
  const current = useRef(number);
  current.current = number;
  /** Counts what was written here: a read asked before a write says what is no longer so. */
  const written = useRef(0);
  const lastAsked = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);

  const openRef = useRef(open);
  openRef.current = open;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const latest = useMemo(() => latestOnly(async (): Promise<OverviewAnswer | null> => {
    if (number === null) return null;
    const before = written.current;
    lastAsked.current = Date.now();
    const answer = await ask(number);
    // Of another conversation by now, or older than what was written.
    if (current.current !== number || before !== written.current) return answer;
    setRead((shown) => {
      const kept = shown.number === number ? shown : unread(number);
      if ('data' in answer) return { number, data: answer.data, status: 'ready', stale: false };
      if (answer.unsupported) return { number, data: null, status: 'unsupported', stale: false };
      return kept.data ? { ...kept, stale: true } : { ...kept, status: 'failed' };
    });
    return answer;
  }), [number]);

  // What a read waited for behind another one is asked about again when its turn comes.
  const inUse = useCallback(() => mounted.current && current.current === number, [number]);
  /** A read someone asked for. */
  const refresh = useCallback(() => latest(inUse), [latest, inUse]);
  /** A read of its own accord: not while the page is hidden. */
  const poll = useCallback(() => { void latest(() => inUse() && !isHidden()); }, [latest, inUse]);

  /** What the hub answered to turning messaging on or off, shown without waiting for the next read. */
  const applyEnabled = useCallback((target: string, enabled: boolean) => {
    // A write for a conversation that was left says nothing about the reads of this one.
    if (current.current !== target) return;
    written.current += 1;
    setRead((shown) => (shown.number === target && shown.data ? { ...shown, data: { ...shown.data, enabled } } : shown));
  }, []);

  useEffect(() => {
    poll();
    document.addEventListener('visibilitychange', poll);
    return () => {
      document.removeEventListener('visibilitychange', poll);
      clearTimeout(later.current);
      later.current = undefined;
    };
  }, [poll]);

  const seen = useRef({ number, changeSignal });
  useEffect(() => {
    const before = seen.current;
    seen.current = { number, changeSignal };
    if (before.number !== number || before.changeSignal === changeSignal || later.current !== undefined) return;
    later.current = setTimeout(() => {
      later.current = undefined;
      poll();
    }, Math.max(0, lastAsked.current + INTERVAL_MS - Date.now()));
  }, [number, changeSignal, poll]);

  const shown = read.number === number ? read : unread(number);
  const neverRead = shown.status === 'failed';

  const pollList = useCallback(() => { void latest(() => inUse() && openRef.current && !isHidden()); }, [latest, inUse]);
  useEffect(() => { if (open) pollList(); }, [open, pollList]);
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(pollList, INTERVAL_MS);
    return () => clearInterval(timer);
  }, [open, pollList]);
  useEffect(() => {
    if (!neverRead) return;
    const timer = setInterval(poll, INTERVAL_MS);
    return () => clearInterval(timer);
  }, [neverRead, poll]);

  return { ...shown, refresh, applyEnabled };
}
