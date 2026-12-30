import { useEffect, useRef, useState, type FocusEvent, type PointerEvent } from 'react';

/** How long after a finger or button is lifted the click may still come. */
export const CLICK_WAIT_MS = 300;

/**
 * Whether the list is being worked on: a mouse over it, the keyboard in it, or something being pressed (a finger does not hover,
 * and what is under it must still be there when it is lifted). Goes with `usePressGuard`, which checks the click itself.
 */
export function useHeldStill() {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  /** Numbers the press that is going on; 0: none. */
  const [press, setPress] = useState(0);
  const presses = useRef(0);

  useEffect(() => {
    if (press === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => setPress(0);
    const releaseAfter = (ms: number) => () => {
      clearTimeout(timer);
      timer = setTimeout(release, ms);
    };
    const listeners: [string, () => void][] = [
      ['pointerup', releaseAfter(CLICK_WAIT_MS)],
      // Once the click has been handled.
      ['click', releaseAfter(0)],
      ['pointercancel', release],
    ];
    for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
    // Lifted where nothing is told of it: the window itself lost the focus (not an element in it, which does not bubble here).
    window.addEventListener('blur', release);
    return () => {
      clearTimeout(timer);
      for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
      window.removeEventListener('blur', release);
    };
  }, [press]);

  return {
    still: hovered || focused || press !== 0,
    /** Something is being pressed: its click is still to come. */
    pressed: press !== 0,
    handlers: {
      onPointerEnter: (event: PointerEvent) => { if (event.pointerType === 'mouse') setHovered(true); },
      // A list that appears under the pointer (as what covered it closes) may get no `pointerenter`.
      onPointerMove: (event: PointerEvent) => { if (!hovered && event.pointerType === 'mouse') setHovered(true); },
      onPointerLeave: () => setHovered(false),
      onPointerDownCapture: () => setPress(++presses.current),
      // Scrolled: what was under the pointer is no longer there.
      onWheel: () => setPress(0),
      onFocus: () => setFocused(true),
      onBlur: (event: FocusEvent) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); },
    },
  };
}
