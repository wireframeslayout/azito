// Nothing in the activity moves under a finger or a mouse, and a press is never taken by what came to its place. Made of
// what the lists of the new screen already use.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useHeldStill } from '../../../hooks/useHeldStill';
import { usePressedTarget } from '../../../hooks/usePressedTarget';
import { useRestingHold } from '../../../hooks/useRestingHold';

interface Steadiness {
  /** A mouse is over the panel or something in it is pressed. */
  held: boolean;
  /** Numbers the times a panel left alone lets what waited in. */
  rests: number;
  /** Says that there is something that waits. */
  waiting: () => void;
}

export const SteadyContext = createContext<Steadiness>({ held: false, rests: 0, waiting: () => {} });

/** What goes around the whole panel. */
export function useSteadyPanel() {
  const { still, pressed, handlers: hold } = useHeldStill();
  const pressedTarget = usePressedTarget();
  const [rests, setRests] = useState(0);
  const [waits, setWaits] = useState(0);
  const stir = useRestingHold(still, waits, pressed, useCallback(() => setRests((n) => n + 1), []));
  const waiting = useCallback(() => setWaits((n) => n + 1), []);
  const steadiness = useMemo(() => ({ held: still, rests, waiting }), [still, rests, waiting]);
  return {
    steadiness,
    // No focus handlers: the keyboard stays on its element however the rows move, and holds nothing.
    handlers: {
      ...pressedTarget,
      onPointerDownCapture: (event: PointerEvent) => {
        pressedTarget.onPointerDownCapture(event);
        hold.onPointerDownCapture();
      },
      onPointerEnter: hold.onPointerEnter,
      onPointerLeave: hold.onPointerLeave,
      onPointerMove: (event: PointerEvent) => {
        hold.onPointerMove(event);
        if (event.pointerType === 'mouse') stir();
      },
      onWheel: hold.onWheel,
    },
  };
}

/**
 * `latest`, except while the panel is held: then what is on screen stays. The first thing read is shown at once, and after
 * `release` (the person asked for something) the next one is.
 */
export function useSteadyRows<T>(latest: T | null): { shown: T | null; release: () => void } {
  const { held, rests, waiting } = useContext(SteadyContext);
  const kept = useRef({ value: latest, rests, asked: false });
  const released = kept.current.asked && latest !== kept.current.value;
  // The same for the same input, so it can be noted while drawing.
  if (!held || released || kept.current.value === null || kept.current.rests !== rests) {
    kept.current = { value: latest, rests, asked: kept.current.asked && latest === kept.current.value };
  }
  const behind = JSON.stringify(latest) !== JSON.stringify(kept.current.value);
  const content = behind ? JSON.stringify(latest) : null;
  useEffect(() => { if (content !== null) waiting(); }, [content, waiting]);
  const release = useCallback(() => { kept.current.asked = true; }, []);
  return { shown: kept.current.value, release };
}
