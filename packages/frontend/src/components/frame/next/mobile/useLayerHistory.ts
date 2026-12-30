import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { newThreadRequestFromLocation, requestFromLocation, tabRequestFromLocation, threadRequestFromLocation } from '../openRequest';
import { isGlobalPagePath, projectIdOfPath } from '../../../../paths';
import { isTabsSheet, layerState, readLayers } from './mobileLayers';

/** Whether the location still asks for something to be opened. */
function asksToOpen(pathname: string, search: string, state: unknown): boolean {
  return tabRequestFromLocation(state) !== null || newThreadRequestFromLocation(state) !== null
    || threadRequestFromLocation(search, state) !== null || requestFromLocation(search, state, projectIdOfPath(pathname)) !== null;
}

/**
 * With nothing open, the list of threads is what is shown. It is written into the entry, so that "back" from what is chosen
 * there returns to it; it goes again when a tab appears on that same entry, by a request that was still being looked up.
 * The list of tabs goes with the last tab: it would otherwise open by itself once there are tabs again.
 */
export function useUnpromptedList(tabCount: number | null): void {
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const had = useRef(tabCount);

  useEffect(() => {
    const appeared = had.current === 0 && tabCount !== null && tabCount > 0;
    had.current = tabCount;
    if (tabCount === null || isGlobalPagePath(pathname)) return;
    const layers = readLayers(state);
    const to = `${pathname}${search}`;
    if (appeared && layers.unprompted) {
      navigate(to, { replace: true, state: layerState(state, { ...layers, list: false, unprompted: false }) });
    } else if (tabCount === 0 && (!layers.list || isTabsSheet(layers.sheet)) && !asksToOpen(pathname, search, state)) {
      const sheet = isTabsSheet(layers.sheet) ? null : layers.sheet;
      navigate(to, { replace: true, state: layerState(state, { list: true, unprompted: layers.list ? layers.unprompted : true, sheet }) });
    }
  }, [tabCount, pathname, search, state, navigate]);
}
