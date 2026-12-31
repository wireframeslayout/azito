// Where a conversation's heading puts what it holds, when it has no row of its own: the buttons into the thread's header,
// the rest into the thread's menu.

import { createContext, useEffect, useRef, type RefObject } from 'react';
import type { ContextMenuItem } from '../ContextMenu';

export interface ThreadHeaderSlot {
  /** True for the conversation on screen: the others put nothing there. */
  active: boolean;
  buttons: HTMLElement | null;
  /** What holds the menu's button, for the focus to come back to. */
  menu: RefObject<HTMLDivElement | null>;
  setMenuItems: (items: ContextMenuItem[] | null) => void;
}

/** Null where a conversation keeps its own heading. */
export const ThreadHeaderSlotContext = createContext<ThreadHeaderSlot | null>(null);

/** Keeps the thread's menu up to date with `items`, which are made anew at every draw. */
export function useHeaderMenuItems(slot: ThreadHeaderSlot | null, items: ContextMenuItem[]): void {
  const latest = useRef(items);
  latest.current = items;
  const set = slot?.active ? slot.setMenuItems : undefined;
  const signature = JSON.stringify(items.map(({ label, disabled, selected }) => [label, disabled, selected]));
  useEffect(() => {
    if (!set) return;
    set(latest.current.map((item, at) => ({ ...item, onClick: () => latest.current[at].onClick() })));
    return () => set(null);
  }, [set, signature]);
}
