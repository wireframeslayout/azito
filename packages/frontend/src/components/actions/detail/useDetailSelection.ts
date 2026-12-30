// Which item the detail shows, whether it was asked to be opened, and where the keyboard goes.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ActionStore } from '../actionStore';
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

export function useDetailSelection(store: ActionStore, root: RefObject<HTMLElement | null>) {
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
    (row ?? root.current!.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus();
  }, [root]);

  const back = useCallback(() => {
    if (wide) {
      focusRow(shown!);
      return;
    }
    returnTo.current = shown;
    setOver(false);
    setRequest(null);
  }, [wide, shown, focusRow]);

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
    covering: !wide && over && shown !== null,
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
    }, []),
  };
}
