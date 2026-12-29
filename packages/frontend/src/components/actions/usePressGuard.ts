import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';

// A button of the list may be another one when the click comes: a row moved, or what it asks was replaced. Each says in
// `data-press` what pressing it does; a click is taken only if that is what the press began on.

/** What a button of a row does: its kind, the row, and all that would make it another action. */
export function pressValue(kind: string, key: string, ...what: unknown[]): string {
  return JSON.stringify([kind, key, ...what]);
}

interface Press {
  button: HTMLElement | null;
  value: string | undefined;
}

const buttonOf = (target: EventTarget) => (target as Element).closest<HTMLElement>('[data-press]');

export function usePressGuard(onRefused: (key: string) => void) {
  const press = useRef<Press | null>(null);
  const taken = useRef<Press | null>(null);

  const begin = (target: EventTarget) => {
    const button = buttonOf(target);
    press.current = { button, value: button?.dataset.press };
  };

  const click = (event: MouseEvent) => {
    const before = press.current;
    press.current = null;
    taken.current = null;
    // No press was seen: assistive technology or a script activates what is there now.
    if (!before) return;
    const button = buttonOf(event.target);
    // A `data-press-snapshot` button (the bar's) acts on what it held when the press began, so it only has to be the same one.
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
    if (value !== undefined && (button ?? before.button)!.dataset.pressSnapshot === undefined) onRefused((JSON.parse(value) as string[])[1]);
  };

  return {
    /** What the button said when the press that is now a click began. */
    valueAtPress: (button: HTMLElement): string => (taken.current?.button === button ? taken.current.value! : button.dataset.press!),
    handlers: {
      onPointerDownCapture: (event: PointerEvent) => begin(event.target),
      onPointerCancelCapture: () => { press.current = null; },
      onKeyDownCapture: (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (!event.repeat) begin(event.target);
        // A key held down would press again and again what has come to its place.
        else if (buttonOf(event.target)) event.preventDefault();
      },
      onClickCapture: click,
    },
  };
}

export type PressGuard = ReturnType<typeof usePressGuard>;
