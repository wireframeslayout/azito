import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { callApiWithStatus } from '../../../api/contractClient';
import { latestOnly } from './latestOnly';
import type { MessagesOverview } from './types';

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
    const answer = await callApiWithStatus('GET /api/messages/overview', { query: { number, since: startOfToday() } });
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

  const refresh = useMemo(() => latestOnly(async (): Promise<OverviewAnswer | null> => {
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

  /** What the hub answered to turning messaging on or off, shown without waiting for the next read. */
  const applyEnabled = useCallback((target: string, enabled: boolean) => {
    written.current += 1;
    setRead((shown) => (shown.number === target && shown.data ? { ...shown, data: { ...shown.data, enabled } } : shown));
  }, []);

  useEffect(() => {
    const show = () => { if (!isHidden()) void refresh(); };
    show();
    document.addEventListener('visibilitychange', show);
    return () => {
      document.removeEventListener('visibilitychange', show);
      clearTimeout(later.current);
      later.current = undefined;
    };
  }, [refresh]);

  const seen = useRef({ number, changeSignal });
  useEffect(() => {
    const before = seen.current;
    seen.current = { number, changeSignal };
    if (before.number !== number || before.changeSignal === changeSignal || later.current !== undefined) return;
    later.current = setTimeout(() => {
      later.current = undefined;
      if (!isHidden()) void refresh();
    }, Math.max(0, lastAsked.current + INTERVAL_MS - Date.now()));
  }, [number, changeSignal, refresh]);

  const shown = read.number === number ? read : unread(number);
  const neverRead = shown.status === 'failed';

  useEffect(() => { if (open && !isHidden()) void refresh(); }, [open, refresh]);
  useEffect(() => {
    if (!open && !neverRead) return;
    const timer = setInterval(() => { if (!isHidden()) void refresh(); }, INTERVAL_MS);
    return () => clearInterval(timer);
  }, [open, neverRead, refresh]);

  return { ...shown, refresh, applyEnabled };
}
