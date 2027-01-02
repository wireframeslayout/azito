import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { isGlobalPagePath } from '../../../../paths';
import { historyIndex } from '../history/historyIndex';
import { recordedOf } from '../history/tabHistory';
import type { RemoveThrough } from '../tabs/tabTypes';
import { markerOf } from './BackCloses';
import { readLayers } from './mobileLayers';
import { useMobileLayers } from './useMobileLayers';

/** Once the history has moved, and what follows from that has been drawn. */
const afterPop = (action: () => void): void => window.addEventListener('popstate', () => setTimeout(action), { once: true });

const entryState = (): unknown => (window.history.state as { usr?: unknown } | null)?.usr;

interface ClosingWays {
  /** For a thread and a project: the list of threads is shown, and then the tab is removed. */
  toList: RemoveThrough;
  /** For the rest: one "back", and to the list where that still shows the tab numbered `tabNo`. */
  back: (tabNo: number) => RemoveThrough;
}

/**
 * Removes the tab on screen only once it has been left: removed first, its neighbour in a row nobody sees would come up.
 * The ways are given to the closing, which calls them only once the tab may go: told to keep an edit, the person stays.
 */
export function useCloseAfterBack(): ClosingWays {
  const { back, showList } = useMobileLayers();
  const { key: entry, state } = useLocation();
  /** What is removed once the list is drawn. */
  const listed = useRef<(() => void) | null>(null);

  useEffect(() => {
    const remove = listed.current;
    if (!remove || !readLayers(state).list) return;
    listed.current = null;
    setTimeout(remove);
  }, [entry]);

  const toList = (remove: () => void) => {
    listed.current = remove;
    showList();
  };
  const backFrom = (tabNo: number, remove: () => void) => {
    // With nothing behind, "back" is the list.
    if (historyIndex() === 0) {
      toList(remove);
      return;
    }
    afterPop(() => {
      const come = entryState();
      const stillThere = !readLayers(come).list && !isGlobalPagePath(window.location.pathname) && recordedOf(come)?.includes(tabNo);
      if (stillThere) latest.current.toList(remove);
      else remove();
    });
    back();
  };
  const latest = useRef({ toList, backFrom });
  latest.current = { toList, backFrom };

  // The menu or the question the closing was chosen in has an entry of its own, which is left first.
  const onceLeft = (go: () => void) => {
    if (markerOf(entryState()) === null) go();
    else afterPop(go);
  };
  return {
    toList: (remove) => onceLeft(() => latest.current.toList(remove)),
    back: (tabNo) => (remove) => onceLeft(() => latest.current.backFrom(tabNo, remove)),
  };
}
