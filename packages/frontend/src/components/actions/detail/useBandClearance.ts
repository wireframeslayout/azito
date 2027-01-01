import { useEffect, type RefObject } from 'react';
import { isKeyboardOpen } from '../../../lib/softKeyboard';

/**
 * A band that stays at the bottom of what scrolls lies over its end: what is brought into view is to stop above it. The
 * field being written in is brought there again when the heights change while the keyboard is up.
 */
export function useBandClearance(scroller: RefObject<HTMLElement | null>, band: RefObject<HTMLElement | null>, hasBand: boolean): void {
  useEffect(() => {
    const area = scroller.current;
    if (!area) return undefined;
    const clear = () => {
      area.style.scrollPaddingBottom = `${band.current?.offsetHeight ?? 0}px`;
      const field = document.activeElement;
      if (isKeyboardOpen() && field instanceof HTMLElement && area.contains(field) && field.matches('input, textarea')) {
        field.scrollIntoView?.({ block: 'nearest' });
      }
    };
    const observer = new ResizeObserver(clear);
    observer.observe(area);
    if (band.current) observer.observe(band.current);
    return () => observer.disconnect();
  }, [scroller, band, hasBand]);
}
