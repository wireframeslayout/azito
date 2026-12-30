import { useEffect } from 'react';

/** How far above its resting place from the bottom a toast is, when something is pinned there. */
export const TOAST_LIFT = '--toast-lift';
export const TOAST_BOTTOM = 20;
/** A bar whose lower edge is this close to the bottom of the window is where toasts appear. */
const TOAST_ZONE = 100;

/** What each bar on screen asks for: the toasts stand above the highest one. */
const lifts = new Map<object, number>();

function setLift(owner: object, lift: number | null): void {
  if (lift === null) lifts.delete(owner);
  else lifts.set(owner, lift);
  const { style } = document.documentElement;
  if (lifts.size === 0) style.removeProperty(TOAST_LIFT);
  else style.setProperty(TOAST_LIFT, `${Math.max(...lifts.values())}px`);
}

/** Keeps toasts above a bar pinned to the bottom of the window, so that they never cover its buttons. */
export function useToastClearance(bar: React.RefObject<HTMLElement | null>, shown: boolean): void {
  useEffect(() => {
    if (!shown) return undefined;
    const owner = {};
    const place = () => {
      const box = bar.current?.getBoundingClientRect();
      const lift = box && box.bottom > window.innerHeight - TOAST_ZONE ? Math.max(0, window.innerHeight - box.top + 8 - TOAST_BOTTOM) : 0;
      setLift(owner, lift);
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      setLift(owner, null);
    };
  });
}
