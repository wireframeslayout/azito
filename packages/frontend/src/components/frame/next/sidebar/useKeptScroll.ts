import { useLayoutEffect, useRef, type RefObject, type UIEvent } from 'react';

/**
 * Puts a scrolling box back where it was when it was last on screen. Spread the result on the box.
 * `shown`: false while it is kept unseen, where it may be given another height: what that does to its place is not kept.
 */
export function useKeptScroll<E extends HTMLElement = HTMLDivElement>(kept: RefObject<number>, shown = true) {
  const box = useRef<E>(null);
  useLayoutEffect(() => { if (shown) box.current!.scrollTop = kept.current!; }, [kept, shown]);
  return {
    ref: box,
    onScroll: (event: UIEvent<E>) => {
      // Not what a list inside it says of itself.
      if (shown && event.target === event.currentTarget) kept.current = event.currentTarget.scrollTop;
    },
  };
}
