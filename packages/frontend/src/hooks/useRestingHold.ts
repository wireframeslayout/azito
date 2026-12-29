import { useEffect, useRef, useState } from 'react';

/** How long a held list is left alone before what waited is shown. */
export const REST_MS = 3_000;

/**
 * For a list held by a pointer or a focus that may only be lying there: `onRest` is called once nothing was done with it
 * for `REST_MS`, and again after each later change while it stays so. `stir` says something was done; `changed` is any
 * value that is another one when there is something new to show. While `busy` (something is pressed), it waits.
 */
export function useRestingHold(held: boolean, changed: unknown, busy: boolean, onRest: () => void) {
  const [rested, setRested] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setRested(false);
  };
  const stir = () => {
    stop();
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setRested(true);
    }, REST_MS);
  };

  useEffect(() => stop, []);
  // Not put off by further changes: they may come without a pause.
  useEffect(() => {
    if (!held) stop();
    else if (timer.current === undefined) stir();
  }, [held, changed]);
  useEffect(() => {
    if (!rested || busy) return;
    setRested(false);
    onRest();
  }, [rested, busy, onRest]);

  return stir;
}
