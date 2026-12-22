import { useLayoutEffect, useRef, type FocusEvent } from 'react';

/**
 * A button of the bar can go away (or be disabled) by its own action: saving removes "Save". The focus it held would
 * fall to the page, so it moves to the last button of the area ("…"), which is always there.
 */
export function useKeepFocus() {
  const area = useRef<HTMLDivElement>(null);
  const focused = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const last = focused.current;
    if (!last || (last.isConnected && !last.disabled)) return;
    focused.current = null;
    if (document.activeElement !== document.body && document.activeElement !== last) return;
    Array.from(area.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []).at(-1)?.focus();
  });
  return {
    area,
    onFocus: (event: FocusEvent) => { focused.current = event.target instanceof HTMLButtonElement ? event.target : null; },
    // Leaving for another element is the user's own move; a button that is removed or disabled names none.
    onBlur: (event: FocusEvent) => { if (event.relatedTarget) focused.current = null; },
  };
}
