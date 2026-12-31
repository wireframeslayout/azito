import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { asksToOpen } from '../openRequest';
import { historyIndex } from '../history/historyIndex';
import { isGlobalPagePath, paths } from '../../../../paths';
import { isTabsSheet, layerState, readLayers } from './mobileLayers';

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
      navigate(to, { replace: true, state: layerState(state, { ...layers, list: true, unprompted: layers.list ? layers.unprompted : true, sheet }) });
    }
  }, [tabCount, pathname, search, state, navigate]);
}

/**
 * Entered with something shown: the list is put under it, once, so that "back" comes to the list before it leaves the app.
 */
export function useListUnderneath(tabCount: number | null): void {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const done = useRef(false);

  useEffect(() => {
    if (done.current || tabCount === null || asksToOpen(pathname, search, state)) return;
    done.current = true;
    const layers = readLayers(state);
    if (historyIndex() > 0 || layers.list || layers.sheet !== null || (tabCount === 0 && !isGlobalPagePath(pathname))) return;
    navigate(paths.root(), { replace: true, state: layerState(null, { list: true, unprompted: false, sheet: null, detail: null }) });
    navigate(`${pathname}${search}${hash}`, { state });
  }, [tabCount, pathname, search, hash, state, navigate]);
}
