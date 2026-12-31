import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { isOpen, watchClosables, type Closable } from '../../../../lib/closeOnBack';
import { historyIndex } from '../history/historyIndex';

/** Grows over reloads too: an entry of before is never taken for one of now. */
let lastMarker = Date.now();

export const markerOf = (state: unknown): number | null => (state as { closesOnBack?: number } | null)?.closesOnBack ?? null;

let dropped: number | null = null;
/** Whether the entry is being left because what it was for has closed by itself; true once for each such leave. */
export function takeDropped(marker: number): boolean {
  const taken = marker === dropped;
  if (taken) dropped = null;
  return taken;
}

let holding: Map<Closable, number> | null = null;
/** Whether the entry is one of something that is gone, which is passed over at once (where these take entries at all). */
export const isPassedOver = (marker: number): boolean => holding !== null && ![...holding.values()].includes(marker);

/**
 * Gives each sheet and dialog that opens a history entry of its own, so that "back" closes the top one, and never leaves
 * the app instead. Drawn in one place, only where "back" is to do that.
 */
export default function BackCloses(): null {
  const location = useLocation();
  const navigate = useNavigate();
  const type = useNavigationType();
  /** The open things that have an entry, with its marker. */
  const held = useRef(new Map<Closable, number>());
  /** True while the entry of a thing that closed by itself is being left: nothing is added meanwhile. */
  const dropping = useRef(false);
  const waiting = useRef<Closable[]>([]);
  const last = useRef({ key: location.key, index: historyIndex() });

  useEffect(() => {
    holding = held.current;
    return () => { holding = null; };
  }, []);

  const push = useCallback((item: Closable) => {
    const marker = ++lastMarker;
    held.current.set(item, marker);
    const { pathname, search } = window.location;
    const usr = (window.history.state as { usr?: object } | null)?.usr;
    navigate(`${pathname}${search}`, { state: { ...usr, closesOnBack: marker } });
  }, [navigate]);

  useEffect(() => watchClosables({
    opened: (item) => {
      if (held.current.has(item)) return;
      if (dropping.current) waiting.current.push(item);
      else push(item);
    },
    // Not at once: what it was closed for may go somewhere, or open the next one.
    closed: (item) => {
      setTimeout(() => {
        const marker = held.current.get(item);
        if (isOpen(item) || marker === undefined) return;
        held.current.delete(item);
        if (markerOf((window.history.state as { usr?: unknown } | null)?.usr) !== marker) return;
        dropping.current = true;
        dropped = marker;
        navigate(-1);
      });
    },
  }), [push, navigate]);

  useEffect(() => {
    if (last.current.key === location.key) return;
    const back = historyIndex() <= last.current.index;
    last.current = { key: location.key, index: historyIndex() };
    if (type !== 'POP') return;
    if (dropping.current) {
      dropping.current = false;
      const next = waiting.current.splice(0).filter(isOpen);
      if (next.length > 0) {
        next.forEach(push);
        return;
      }
    }
    const marker = markerOf(location.state);
    // Those opened after the entry that was come to, the last first.
    const above = [...held.current].filter(([, own]) => marker === null || own > marker).sort((a, b) => b[1] - a[1]);
    const stayed: Closable[] = [];
    for (const [item] of above) {
      held.current.delete(item);
      if (item.close() === false) stayed.push(item);
    }
    // One that stays (it is busy) has its entry again at once: a second "back" may come in the next moment.
    if (stayed.length > 0) {
      stayed.reverse().forEach(push);
      return;
    }
    // The entry of something that is gone: there is nothing to see on it.
    if (marker !== null && ![...held.current.values()].includes(marker)) navigate(back ? -1 : 1);
  }, [location.key, location.state, type, navigate, push]);
  return null;
}
