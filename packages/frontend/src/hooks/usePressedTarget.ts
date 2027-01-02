// Around a surface whose parts move (a sidebar, a sheet): a click lands on whatever is under the finger by then. A click
// that comes to another control than the one pressed is stopped, and what was pressed is done instead, if it is still there.
// Only what is within the surface in the document is its own: a dialog that is a child to React and drawn elsewhere is not.

import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { CLICK_WAIT_MS } from './useHeldStill';

const PRESSABLE = 'button, a[href], input, select, textarea, [role="treeitem"], [role="button"], [data-press]';
/** A list that checks its own presses (`usePressGuard`): what is pressed and clicked inside one is left to it. */
export const OWN_GUARD = 'data-guards-own-press';
/** Farther than this between the press and the click was not a tap on it. */
const TAP_SLOP_PX = 10;

interface Press {
  control: HTMLElement | null;
  /** Where the control was, to tell one that moved from a pointer that left it. */
  top: number;
  left: number;
  x: number;
  y: number;
  by: number;
}

const controlOf = (target: EventTarget) => (target as Element).closest<HTMLElement>(PRESSABLE);
const placeOf = (control: HTMLElement | null) => {
  const { top, left } = control?.getBoundingClientRect() ?? { top: 0, left: 0 };
  return { top, left };
};
const hasMoved = ({ control, top, left }: Press) => {
  const now = placeOf(control);
  return now.top !== top || now.left !== left;
};
const usable = (control: HTMLElement) => control.isConnected && !control.matches(':disabled, [aria-disabled="true"]') && !control.closest('[inert]');
const sameOwnList = (a: Element, b: Element) => a.closest(`[${OWN_GUARD}]`) !== null && a.closest(`[${OWN_GUARD}]`) === b.closest(`[${OWN_GUARD}]`);

export function usePressedTarget() {
  const press = useRef<Press | null>(null);
  const forgetting = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Lifted and no click here (lifted elsewhere): a later click without a press is not checked against it.
  useEffect(() => {
    const lifted = (event: globalThis.PointerEvent) => {
      if (press.current?.by !== event.pointerId) return;
      clearTimeout(forgetting.current);
      forgetting.current = setTimeout(() => { press.current = null; }, CLICK_WAIT_MS);
    };
    window.addEventListener('pointerup', lifted, true);
    return () => {
      clearTimeout(forgetting.current);
      window.removeEventListener('pointerup', lifted, true);
    };
  }, []);

  const forget = () => {
    clearTimeout(forgetting.current);
    press.current = null;
  };

  return {
    onPointerDownCapture: (event: PointerEvent) => {
      if (event.isPrimary === false) return;
      forget();
      if (!event.currentTarget.contains(event.target as Node)) return;
      const control = controlOf(event.target);
      press.current = { control, ...placeOf(control), x: event.clientX, y: event.clientY, by: event.pointerId };
    },
    // Taken over for scrolling or zooming: no click is to come.
    onPointerCancelCapture: forget,
    onKeyDownCapture: (_event: KeyboardEvent) => forget(),
    onClickCapture: (event: MouseEvent) => {
      const before = press.current;
      forget();
      if (!event.currentTarget.contains(event.target as Node)) return;
      const landed = controlOf(event.target);
      // No press was seen (assistive technology, a script, what is done below), or the click is on what was pressed.
      if (!before || landed === before.control) return;
      const pressed = before.control;
      // On nothing: what was pressed has moved from under the finger, or the finger has left it.
      if (!landed && !hasMoved(before)) return;
      if (pressed && sameOwnList(pressed, landed ?? (event.target as Element))) return;
      event.preventDefault();
      event.stopPropagation();
      const travelled = Math.hypot(event.clientX - before.x, event.clientY - before.y);
      if (pressed && travelled <= TAP_SLOP_PX && usable(pressed)) pressed.click();
    },
  };
}
