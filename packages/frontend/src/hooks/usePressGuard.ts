// A button of a list may be another one when the click comes: a row moved, or what it stands for was replaced. Each button says
// in `data-press` what pressing it does; a click is taken only if that is what the press began on.
//
// Use it together with `useHeldStill` (and `useKeptPlaces` for the rows): holding the rows keeps the button under the finger,
// and this refuses the click when something changed all the same. Neither is enough alone.

import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { CLICK_WAIT_MS } from './useHeldStill';

/**
 * The `data-press` of a button of a row, as JSON: what kind of button it is, then the key of the row (the second one is who
 * `onRefused` is told of), then all that would make it another action.
 *
 * A button that acts on several rows also sets `data-press-snapshot`. Its value is any JSON; it is not compared, the handler
 * reads with `valueAtPress` what it held when the press began, and `onRefused` is never told of it.
 */
export type PressValue = [kind: string, rowKey: string, ...what: unknown[]];

export function pressValue(...value: PressValue): string {
  return JSON.stringify(value);
}

interface Press {
  button: HTMLElement | null;
  value: string | undefined;
  /** The pointer or the key it was made with. */
  by: number | string;
}

const rowKeyOf = (value: string): string => (JSON.parse(value) as PressValue)[1];

const buttonOf = (target: EventTarget) => (target as Element).closest<HTMLElement>('[data-press]');

/**
 * `onRefused` is told the row of the button the click came to, and the row the press began on (undefined: on no button), for a
 * list where doing what was pressed is the right thing after all.
 */
export function usePressGuard(onRefused: (key: string, pressedKey: string | undefined) => void) {
  const press = useRef<Press | null>(null);
  const taken = useRef<Press | null>(null);
  const forgetting = useRef<ReturnType<typeof setTimeout>>(undefined);

  const begin = (target: EventTarget, by: Press['by']) => {
    clearTimeout(forgetting.current);
    const button = buttonOf(target);
    press.current = { button, value: button?.dataset.press, by };
  };

  // Every press is seen, also one begun outside the list: what grows under it can bring a button of the list to where it
  // is lifted. Such a press is on none of the list's buttons (the list's own handler, which runs after, says otherwise).
  // Lifted and no click came (lifted elsewhere): the press is over, and a later click without one is not checked against it.
  useEffect(() => {
    // A second finger does not take the place of the one that is down.
    const pressed = (event: globalThis.PointerEvent) => {
      if (event.isPrimary === false) return;
      clearTimeout(forgetting.current);
      press.current = { button: null, value: undefined, by: event.pointerId };
    };
    const cancelled = (event: globalThis.PointerEvent) => { if (press.current?.by === event.pointerId) press.current = null; };
    const lifted = (event: globalThis.PointerEvent | globalThis.KeyboardEvent) => {
      // Another finger or key is no end of it.
      if (press.current?.by !== ('key' in event ? event.key : event.pointerId)) return;
      clearTimeout(forgetting.current);
      forgetting.current = setTimeout(() => { press.current = null; }, CLICK_WAIT_MS);
    };
    window.addEventListener('pointerdown', pressed, true);
    window.addEventListener('pointercancel', cancelled, true);
    window.addEventListener('pointerup', lifted, true);
    window.addEventListener('keyup', lifted, true);
    return () => {
      clearTimeout(forgetting.current);
      window.removeEventListener('pointerdown', pressed, true);
      window.removeEventListener('pointercancel', cancelled, true);
      window.removeEventListener('pointerup', lifted, true);
      window.removeEventListener('keyup', lifted, true);
    };
  }, []);

  const click = (event: MouseEvent) => {
    const before = press.current;
    press.current = null;
    taken.current = null;
    // No press was seen: assistive technology or a script activates what is there now.
    if (!before) return;
    const button = buttonOf(event.target);
    // A `data-press-snapshot` button acts on what it held when the press began, so it only has to be the same one.
    if (button && (button.dataset.pressSnapshot !== undefined ? button === before.button : button.dataset.press === before.value)) {
      taken.current = before;
      return;
    }
    if (button) {
      event.preventDefault();
      event.stopPropagation();
    } else if (!before.button || before.button.dataset.press === before.value) {
      return;
    }
    const value = button?.dataset.press ?? before.value;
    if (value !== undefined && (button ?? before.button)!.dataset.pressSnapshot === undefined) onRefused(rowKeyOf(value), before.value === undefined ? undefined : rowKeyOf(before.value));
  };

  return {
    /** What the button said when the press that is now a click began. */
    valueAtPress: (button: HTMLElement): string => (taken.current?.button === button ? taken.current.value! : button.dataset.press!),
    handlers: {
      onPointerDownCapture: (event: PointerEvent) => begin(event.target, event.pointerId),
      onPointerCancelCapture: () => { press.current = null; },
      onKeyDownCapture: (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (!event.repeat) begin(event.target, event.key);
        // A key held down would press again and again what has come to its place.
        else if (buttonOf(event.target)) event.preventDefault();
      },
      onClickCapture: click,
    },
  };
}

export type PressGuard = ReturnType<typeof usePressGuard>;
