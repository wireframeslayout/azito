import { useEffect, useRef } from 'react';

/**
 * When something has ended and left the focus on nothing, puts it on what `home` gives, as soon as it gives anything: a
 * conversation that is not on screen at that moment has no button to take it yet.
 */
export function useFocusAfter(going: boolean, home: () => HTMLElement | null): void {
  const was = useRef(going);
  const owed = useRef(false);
  // At every draw: `home` may have nothing until a later one.
  useEffect(() => {
    if (was.current && !going) owed.current = true;
    was.current = going;
    if (!owed.current) return;
    // Later: what closed may still give the focus back itself.
    const timer = setTimeout(() => {
      // The person, or what closed, has put it somewhere.
      if (document.activeElement !== document.body) {
        owed.current = false;
        return;
      }
      const target = home();
      target?.focus({ preventScroll: true });
      if (target && document.activeElement === target) owed.current = false;
    });
    return () => clearTimeout(timer);
  });
}
