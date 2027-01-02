import { useEffect, useRef } from 'react';

/** Longer than this after the end, moving the focus would take the person by surprise. */
const OWED_MS = 2000;

/**
 * When something has ended and left the focus on nothing, puts it on what `home` gives, as soon as it gives anything: a
 * conversation that is not on screen at that moment has no button to take it yet.
 */
export function useFocusAfter(going: boolean, home: () => HTMLElement | null): void {
  const was = useRef(going);
  /** Until when the focus is still to be put somewhere. */
  const until = useRef(0);
  // At every draw: `home` may have nothing until a later one.
  useEffect(() => {
    if (was.current && !going) until.current = Date.now() + OWED_MS;
    was.current = going;
    if (Date.now() > until.current) return;
    // Later: what closed may still give the focus back itself.
    const timer = setTimeout(() => {
      // The person, or what closed, has put it somewhere. A button that takes no press holds nothing.
      const held = document.activeElement;
      if (held !== document.body && !held?.matches(':disabled')) {
        until.current = 0;
        return;
      }
      const target = home();
      target?.focus({ preventScroll: true });
      if (target && document.activeElement === target) until.current = 0;
    });
    return () => clearTimeout(timer);
  });
}
