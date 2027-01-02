import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { isGlobalPagePath, paths } from '../../../../paths';
import { historyIndex } from '../history/historyIndex';
import { layerState, readLayers, type MobileLayers } from './mobileLayers';

export interface MobileLayerActions extends MobileLayers {
  /** As the browser's "back"; to the list where the app has no entry behind this one. */
  back: () => void;
  /** Nothing where the list is shown already. */
  showList: () => void;
  openSheet: (sheet: string) => void;
  closeSheet: () => void;
  /** Back to the list from the item shown over it, as "back" does. */
  closeDetail: () => void;
  /** Closes the sheet, and then does `action`: what it opens does not leave the sheet behind in the history. */
  closeSheetThen: (action: () => void) => void;
}

export function useMobileLayers(): MobileLayerActions {
  const location = useLocation();
  const navigate = useNavigate();
  const layers = readLayers(location.state);
  const current = useRef(location);
  current.current = location;
  /** The entry that "back" was asked of: a second press of the same button would go back twice. */
  const leaving = useRef<string | null>(null);
  const pending = useRef<(() => void) | null>(null);

  // Once left, the entry can be come back to ("forward", or a "back" that was sent forward again).
  useEffect(() => { leaving.current = null; }, [location.key]);

  const showList = useCallback(() => {
    const { pathname, search, state } = current.current;
    if (readLayers(state).list) return;
    const to = isGlobalPagePath(pathname) ? paths.root() : `${pathname}${search}`;
    navigate(to, { state: layerState(null, { list: true, unprompted: false, sheet: null, detail: null }) });
  }, [navigate]);
  const back = useCallback(() => {
    const { key } = current.current;
    if (historyIndex() === 0) {
      showList();
      return;
    }
    if (leaving.current === key) return;
    leaving.current = key;
    navigate(-1);
  }, [navigate, showList]);
  const openSheet = useCallback((sheet: string) => {
    const { pathname, search, state } = current.current;
    if (readLayers(state).sheet === sheet) return;
    navigate(`${pathname}${search}`, { state: layerState(state, { ...readLayers(state), sheet }) });
  }, [navigate]);
  const leave = useCallback((layer: 'sheet' | 'detail') => {
    const { key, state } = current.current;
    if (readLayers(state)[layer] === null || leaving.current === key) return;
    leaving.current = key;
    navigate(-1);
  }, [navigate]);
  const closeSheet = useCallback(() => leave('sheet'), [leave]);
  const closeDetail = useCallback(() => leave('detail'), [leave]);
  const closeSheetThen = useCallback((action: () => void) => {
    pending.current = action;
    closeSheet();
  }, [closeSheet]);

  useEffect(() => {
    const action = pending.current;
    if (!action || layers.sheet !== null) return;
    pending.current = null;
    // Once every effect of this draw has run: what the action reads (the unsaved names) is then in place.
    setTimeout(action);
  }, [location.key, layers.sheet]);

  return { ...layers, back, showList, openSheet, closeSheet, closeDetail, closeSheetThen };
}
