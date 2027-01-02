import { useRef } from 'react';
import { historyIndex } from '../history/historyIndex';
import type { RemoveThrough } from '../tabs/tabTypes';
import { markerOf } from './BackCloses';
import { useMobileLayers } from './useMobileLayers';

/** Once the history has moved, and what follows from that has been drawn. */
const afterPop = (action: () => void): void => window.addEventListener('popstate', () => setTimeout(action), { once: true });

/**
 * Removes the tab on screen once "back" has left it: removed first, its neighbour in a row nobody sees would come up. It is
 * given to the closing, which calls it only once the tab may go: told to keep an edit, the person stays on it.
 */
export function useCloseAfterBack(): RemoveThrough {
  const { back } = useMobileLayers();
  const leave = (remove: () => void) => {
    // With nothing behind, "back" is the list, which is gone to without a step in the history.
    if (historyIndex() === 0) remove();
    else afterPop(remove);
    back();
  };
  const latestLeave = useRef(leave);
  latestLeave.current = leave;
  return (remove) => {
    // The menu or the question it was chosen in has an entry of its own, which is left first.
    if (markerOf((window.history.state as { usr?: unknown } | null)?.usr) === null) latestLeave.current(remove);
    else afterPop(() => latestLeave.current(remove));
  };
}
