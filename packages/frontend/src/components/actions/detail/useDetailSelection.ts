// Which item the detail shows, whether it was asked to be opened, and where the keyboard goes.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useDetailLayer, type ShownDetail } from '../../frame/next/mobile/useDetailLayer';
import { useMobileLayers } from '../../frame/next/mobile/useMobileLayers';
import type { ActionStore } from '../actionStore';
import { itemKey } from '../actionTypes';
import { useActionState } from '../useWaitingItems';
import { readDetail } from './readDetail';

/** From this width of the panel, not of the window, the detail stands beside the list. */
export const WIDE_PX = 900;

/** The request to open an item: it is opened once `ready` and on screen. `seq` tells one press from the next. */
export interface OpenRequest {
  key: string;
  ready: boolean;
  seq: number;
}

function useRoom(ref: RefObject<HTMLElement | null>): { wide: boolean; visible: boolean } {
  const [wide, setWide] = useState(false);
  const [onScreen, setOnScreen] = useState(true);
  const [awake, setAwake] = useState(() => document.visibilityState !== 'hidden');
  useLayoutEffect(() => {
    const element = ref.current!;
    // A hidden panel measures 0, which is not taken for narrow.
    const measure = () => {
      const { width } = element.getBoundingClientRect();
      if (width > 0) setWide(width >= WIDE_PX);
      return width > 0;
    };
    measure();
    const observer = new ResizeObserver(() => setOnScreen(measure()));
    observer.observe(element);
    const woke = () => setAwake(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', woke);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', woke);
    };
  }, [ref]);
  return { wide, visible: onScreen && awake };
}

interface ListOfDetail {
  /** As the history names it: `actions`, or `actions:<thread>`. */
  list: string;
  isVisible: boolean;
  /** Makes ready to show an item the history names; false where this list does not have it as that kind of thing. */
  restore: (key: string, kind: string) => boolean;
}

export function useDetailSelection(store: ActionStore, root: RefObject<HTMLElement | null>, { list, isVisible, restore }: ListOfDetail) {
  const narrow = useIsMobile();
  const layers = useMobileLayers();
  const { wide, visible } = useRoom(root);
  const [shown, setShown] = useState<string | null>(null);
  /** Opened over the list, where there is no room beside it. */
  const [over, setOver] = useState(false);
  const [request, setRequest] = useState<OpenRequest | null>(null);
  const presses = useRef(0);
  const returnTo = useRef<string | null>(null);

  const load = useCallback(async (key: string) => {
    if (await readDetail(store, key)) setRequest((current) => (current?.key === key ? { ...current, ready: true } : current));
  }, [store]);

  const open = useCallback((key: string) => {
    setShown(key);
    setOver(true);
    setRequest({ key, ready: false, seq: ++presses.current });
    void load(key);
  }, [load]);

  const follow = useCallback((key: string) => {
    setShown(key);
    // Left before it was read: coming back to it later is not opening it.
    setRequest((current) => (current?.key === key ? current : null));
  }, []);

  const focusRow = useCallback((key: string) => {
    const rows = root.current!.querySelectorAll<HTMLElement>('ul:not([hidden]) > li[data-row]');
    const row = [...rows].find((candidate) => candidate.dataset.row === key) ?? rows[0];
    const target = row ?? root.current!.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? root.current;
    // The list is where it was left: it moves only as far as the row needs to be seen.
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'nearest' });
  }, [root]);

  /** Puts the list in the detail's place. */
  const uncover = useCallback(() => {
    returnTo.current = shown;
    setOver(false);
    setRequest(null);
  }, [shown]);

  const adopt = useCallback((detail: ShownDetail | null) => {
    if (detail === null) {
      if (over) uncover();
      return true;
    }
    const { item: key, kind } = detail;
    // Come back to what is still chosen: shown as it was left, not opened anew.
    if (key === shown) {
      setOver(true);
      return true;
    }
    if (!restore(key, kind)) return false;
    open(key);
    return true;
  }, [over, shown, uncover, restore, open]);
  // Not listed yet (asked for from elsewhere) or gone: what was read of it says what it is.
  const kind = useActionState(store, (state) => (shown === null
    ? undefined
    : state.list?.items.find((item) => itemKey(item) === shown)?.kind ?? state.details[shown]?.read?.item.kind));
  const forget = useDetailLayer({ list, isVisible, shown: over && shown !== null && kind !== undefined ? { item: shown, kind } : null, adopt });

  const back = useCallback(() => {
    if (wide) focusRow(shown!);
    // The history has the item: leaving it is one "back", and the list follows from that.
    else if (narrow && layers.detail?.list === list) layers.closeDetail();
    else {
      uncover();
      forget();
    }
  }, [wide, shown, focusRow, narrow, layers.detail?.list, layers.closeDetail, list, uncover, forget]);
  const covering = !wide && over && shown !== null;
  useLayoutEffect(() => (covering && isVisible ? store.setCover(back) : undefined), [covering, isVisible, store, back]);

  // Once the list is drawn again.
  useEffect(() => {
    if (over || returnTo.current === null) return;
    focusRow(returnTo.current);
    returnTo.current = null;
  }, [over, focusRow]);

  return {
    wide,
    visible,
    shown,
    request,
    covering,
    open,
    load,
    back,
    /** A row took the keyboard: beside the list, the detail goes with it. */
    follow,
    opened: useCallback(() => setRequest(null), []),
    reset: useCallback(() => {
      setShown(null);
      setOver(false);
      setRequest(null);
      forget();
    }, [forget]),
  };
}
