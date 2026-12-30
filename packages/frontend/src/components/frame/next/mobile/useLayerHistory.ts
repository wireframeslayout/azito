import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { newThreadRequestFromLocation, requestFromLocation, tabRequestFromLocation, threadRequestFromLocation } from '../openRequest';
import { isGlobalPagePath, projectIdOfPath } from '../../../../paths';
import { isTabsSheet, layerState, readLayers } from './mobileLayers';

/** A dialog that is open and is not one of the layers: those say so with `data-mobile-layer` on their content. */
function foreignDialog(): boolean {
  return [...document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"]')]
    .some((dialog) => !dialog.closest('[inert]') && !dialog.querySelector('[data-mobile-layer]'));
}

/**
 * Used in one place. While a dialog that is not a layer is open, "back" does not change what lies behind it: it goes
 * forward again, and over the list the dialog is closed instead.
 */
export function useBackUnderDialogs(): void {
  const location = useLocation();
  const navigate = useNavigate();
  const type = useNavigationType();
  const last = useRef({ key: location.key, layers: readLayers(location.state) });
  const bounced = useRef(false);

  useEffect(() => {
    const before = last.current;
    if (before.key === location.key) return;
    const layers = readLayers(location.state);
    last.current = { key: location.key, layers };
    if (type !== 'POP') return;
    if (bounced.current) {
      bounced.current = false;
      // Back where it was: a sheet over the list closes as its Escape would close it.
      if (layers.list) document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } else if ((before.layers.list !== layers.list || before.layers.sheet !== layers.sheet) && foreignDialog()) {
      bounced.current = true;
      navigate(1);
    }
  }, [location.key, location.state, type, navigate]);
}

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
