import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * What a notice above the list says, changed only when the rows on screen stay where they are: by scrolling the list by as much
 * as the notice grew or shrank, or, where the list cannot be scrolled so, once nobody is touching it. A notice that gets shorter
 * by more than the list can be scrolled keeps the rest as room until then.
 */
export function useSteadyNotice(wanted: string, list: RefObject<HTMLElement | null>, notice: RefObject<HTMLElement | null>, touched: boolean): string {
  const [shown, setShown] = useState(wanted);
  const height = useRef(0);

  useLayoutEffect(() => {
    if (wanted === shown) return;
    const top = list.current!.scrollTop;
    const scrollable = wanted === '' ? top >= height.current : top > 0;
    if (scrollable || !touched) setShown(wanted);
  }, [wanted, shown, touched, list]);

  useLayoutEffect(() => {
    const element = notice.current!;
    element.style.minHeight = '';
    const own = element.offsetHeight;
    const top = list.current!.scrollTop;
    const room = touched ? Math.max(height.current - own - top, 0) : 0;
    if (room > 0) element.style.minHeight = `${own + room}px`;
    const grown = own + room - height.current;
    height.current = own + room;
    if (grown !== 0 && top > 0) list.current!.scrollTop = top + grown;
  }, [shown, touched, list, notice]);

  return shown;
}
