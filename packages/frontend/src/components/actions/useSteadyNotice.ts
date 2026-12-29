import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * What a notice above the list says, changed only when the rows on screen stay where they are: by scrolling the list by as much
 * as the notice grew or shrank, or, where the list cannot be scrolled so, once nobody is touching it.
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
    const next = notice.current!.offsetHeight;
    const grown = next - height.current;
    height.current = next;
    if (grown !== 0 && list.current!.scrollTop > 0) list.current!.scrollTop += grown;
  }, [shown, list, notice]);

  return shown;
}
