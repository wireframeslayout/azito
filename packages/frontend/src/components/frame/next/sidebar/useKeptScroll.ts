import { useLayoutEffect, useRef, type RefObject, type UIEvent } from 'react';

/** Puts a scrolling box back where it was when it was last on screen. Spread the result on the box. */
export function useKeptScroll<E extends HTMLElement = HTMLDivElement>(kept: RefObject<number>) {
  const box = useRef<E>(null);
  useLayoutEffect(() => { box.current!.scrollTop = kept.current!; }, [kept]);
  return {
    ref: box,
    onScroll: (event: UIEvent<E>) => {
      // Not what a list inside it says of itself.
      if (event.target === event.currentTarget) kept.current = event.currentTarget.scrollTop;
    },
  };
}
