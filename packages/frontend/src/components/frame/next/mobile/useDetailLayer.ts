import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useIsMobile } from '../../../../hooks/useIsMobile';
import { isGlobalPagePath } from '../../../../paths';
import { whenEntrySettled } from '../history/entrySettled';
import { layerState, readLayers, type DetailLayer } from './mobileLayers';

export type ShownDetail = Pick<DetailLayer, 'item' | 'kind'>;

interface DetailLayerOptions {
  /** As `DetailLayer.list`. */
  list: string;
  /** Whether the list's tab is the one on screen. */
  isVisible: boolean;
  /** The item shown over the list, or null. */
  shown: ShownDetail | null;
  /**
   * Shows what the history says: this item over the list, or the list (null). False where the item cannot be shown: the
   * history is then taken back to the list.
   */
  adopt: (detail: ShownDetail | null) => boolean;
}

/**
 * On a narrow screen, ties the item shown over a list to the history entry, so that "back" returns to the list. "Back",
 * "forward" and a reload show what the entry says; anything else that shows an item writes it: a new entry over the
 * list's, or over the one of the item before.
 *
 * Returns what is to be called when the person closes the item on a wide screen, where "back" is not tied to it: the entry
 * lets go of it, so that narrowing the screen does not show it again.
 */
export function useDetailLayer({ list, isVisible, shown, adopt }: DetailLayerOptions): () => void {
  const narrow = useIsMobile();
  const location = useLocation();
  const navigate = useNavigate();
  const type = useNavigationType();
  /** The entry last looked at here; null before the first, and after a wide screen. */
  const seen = useRef<string | null>(null);

  const latestAdopt = useRef(adopt);
  latestAdopt.current = adopt;
  useEffect(() => {
    if (!narrow || !isVisible) return undefined;
    // "Back" from an entry that was written but not yet drawn comes to the one last drawn: nothing changes for React.
    const popped = () => {
      const now = window.history.state as { key?: string; usr?: unknown } | null;
      if (now?.key !== seen.current) return;
      const { detail } = readLayers(now?.usr);
      latestAdopt.current(detail?.list === list ? detail : null);
    };
    window.addEventListener('popstate', popped);
    return () => window.removeEventListener('popstate', popped);
  }, [narrow, isVisible, list]);

  useEffect(() => {
    if (!narrow) {
      seen.current = null;
      return undefined;
    }
    const { pathname, state, key } = location;
    const layers = readLayers(state);
    // Something else is over the list.
    if (!isVisible || layers.list || layers.sheet !== null || isGlobalPagePath(pathname)) return undefined;
    const kept = layers.detail?.list === list ? layers.detail : null;
    const first = seen.current === null;
    const arrived = seen.current !== key;
    seen.current = key;
    // Come to for the first time, what was already chosen here (a wide screen narrowed) is what stays.
    if (first ? kept !== null && shown === null : arrived && type === 'POP') {
      if (!adopt(kept)) navigate(-1);
      return undefined;
    }
    if (shown === null || (shown.item === kept?.item && shown.kind === kept.kind)) return undefined;
    return whenEntrySettled(() => {
      const now = window.history.state?.usr as unknown;
      navigate(`${window.location.pathname}${window.location.search}`, {
        replace: kept !== null,
        state: layerState(now, { ...readLayers(now), detail: { list, ...shown } }),
      });
    });
  }, [narrow, isVisible, location.key, shown?.item, shown?.kind]);

  return useCallback(() => {
    const state = window.history.state?.usr as unknown;
    const layers = readLayers(state);
    if (layers.detail?.list !== list) return;
    // Written over the entry: the history gets no longer, and an entry that then looks like the one below is passed over.
    navigate(`${window.location.pathname}${window.location.search}`, { replace: true, state: layerState(state, { ...layers, detail: null }) });
  }, [list, navigate]);
}
