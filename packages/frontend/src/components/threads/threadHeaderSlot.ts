// Where a conversation's heading puts what it holds under a thread, where it has no row of its own: at the end of a row of
// tabs. A narrow screen has room there for the buttons alone, and the rest goes into the thread's menu.

import { createContext, useEffect, useRef, type RefObject } from 'react';
import type { PressGuard } from '../../hooks/usePressGuard';
import type { ContextMenuItem } from '../ContextMenu';

export interface ThreadHeaderSlot {
  /** True for the conversation on screen: the others put nothing there. */
  active: boolean;
  /** The place has little room: "open in CLI" goes into the menu. */
  compact: boolean;
  buttons: HTMLElement | null;
  /** One for all conversations: a press begun on one's button is not taken by another's that came into its place. */
  press: PressGuard['handlers'];
  /** What holds the thread's menu button, for the focus to come back to; used with `setMenuItems`. */
  menu: RefObject<HTMLDivElement | null>;
  /** Puts the rows of the conversation's menu into the thread's; null where its own menu is with the buttons. */
  setMenuItems: ((items: ContextMenuItem[] | null) => void) | null;
}

/** Null outside a thread: a conversation keeps its own heading. */
export const ThreadHeaderSlotContext = createContext<ThreadHeaderSlot | null>(null);

/** Keeps the thread's menu up to date with `items`, which are made anew at every draw. */
export function useHeaderMenuItems(slot: ThreadHeaderSlot | null, items: ContextMenuItem[]): void {
  const latest = useRef(items);
  latest.current = items;
  const set = slot?.active ? slot.setMenuItems : null;
  const signature = JSON.stringify(items.map(({ label, disabled, selected }) => [label, disabled, selected]));
  useEffect(() => {
    if (!set) return;
    set(latest.current.map((item, at) => ({ ...item, onClick: () => latest.current[at].onClick() })));
    return () => set(null);
  }, [set, signature]);
}
