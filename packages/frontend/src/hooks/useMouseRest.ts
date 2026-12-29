import { useEffect, useRef, useState, type PointerEvent } from 'react';

/** How long a mouse stays still over a held list before what waited is shown. */
export const MOUSE_REST_MS = 3_000;

/**
 * Calls `onRest` once each time the mouse has been left still, so that a list does not stay held by a pointer that is only
 * lying there. While `busy` (something is pressed), it waits.
 */
export function useMouseRest(busy: boolean, onRest: () => void) {
  const [rested, setRested] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => {
    clearTimeout(timer.current);
    setRested(false);
  };
  const moved = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    stop();
    timer.current = setTimeout(() => setRested(true), MOUSE_REST_MS);
  };

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!rested || busy) return;
    setRested(false);
    onRest();
  }, [rested, busy, onRest]);

  return { onPointerEnter: moved, onPointerMove: moved, onPointerLeave: stop };
}
