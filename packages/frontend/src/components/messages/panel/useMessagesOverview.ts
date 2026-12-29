import { useCallback, useEffect, useRef, useState } from 'react';
import { readOverview, type MessagesOverview } from './pendingContract';

const INTERVAL_MS = 10_000;

interface Read {
  number: string | null;
  data: MessagesOverview | null;
  /** `unsupported`: the hub has no overview, so nothing of this is offered. */
  status: 'loading' | 'ready' | 'unsupported' | 'failed';
  /** A later read failed: what is shown is what was read before. */
  stale: boolean;
}

const unread = (number: string | null): Read => ({ number, data: null, status: 'loading', stale: false });

function startOfToday(): string {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  return day.toISOString();
}

const isHidden = () => document.visibilityState === 'hidden';

/**
 * The messages of one conversation: read on opening it, when `changeSignal` changes (no more often than every 10 seconds),
 * and every 10 seconds while the list is open. Nothing is read on its own while the page is hidden.
 */
export function useMessagesOverview(number: string | null, changeSignal: string | null, open: boolean) {
  const [read, setRead] = useState<Read>(() => unread(number));
  const current = useRef(number);
  current.current = number;
  const asked = useRef(0);
  const applied = useRef(0);
  const lastAsked = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refresh = useCallback(async () => {
    if (number === null) return;
    const mine = ++asked.current;
    lastAsked.current = Date.now();
    const answer = await readOverview(number, startOfToday()).catch(() => null);
    // Of another conversation by now, or overtaken by a later read.
    if (current.current !== number || mine < applied.current) return;
    applied.current = mine;
    setRead((before) => {
      const kept = before.number === number ? before : unread(number);
      if (answer?.status === 200 && answer.body) return { number, data: answer.body, status: 'ready', stale: false };
      if (answer?.status === 404) return { number, data: null, status: 'unsupported', stale: false };
      return kept.data ? { ...kept, stale: true } : { ...kept, status: 'failed' };
    });
  }, [number]);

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

  useEffect(() => {
    if (!open) return;
    const tick = () => { if (!isHidden()) void refresh(); };
    tick();
    const timer = setInterval(tick, INTERVAL_MS);
    return () => clearInterval(timer);
  }, [open, refresh]);

  const shown = read.number === number ? read : unread(number);
  return { ...shown, refresh };
}
