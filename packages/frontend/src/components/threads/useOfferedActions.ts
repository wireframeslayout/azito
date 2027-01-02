import { useEffect, useRef, type RefObject } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { isEditableTarget } from '../../lib/hotkeys/editable';
import { isNearBottom } from '../transcript/scrollFollow';
import { useWaitingList } from '../actions/useWaitingItems';
import { hasOpenOverlay } from '../ui/overlayLogic';
import { findPaneByTab } from '../../hooks/paneLayoutTree';
import { neighborPane } from '../frame/next/tabs/tabsState';
import type { TabSet } from '../frame/next/tabs/useNextTabs';
import { offerOf, readOffered, writeOffered } from './offeredActionsStorage';

/** How often it is looked again while the person is in the middle of something. */
const RETRY_MS = 500;

/** Whether making the conversations narrower now would take something from the person. */
function isBusy(root: HTMLElement, hasConversation: boolean): boolean {
  const focused = document.activeElement;
  // Typing, a conversion of an IME included.
  if (focused && root.contains(focused) && isEditableTarget(focused)) return true;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) return true;
  if (hasOpenOverlay() || document.querySelector('[role="menu"]')) return true;
  if (!hasConversation) return false;
  // Read at its end, which a narrower column keeps; anywhere else the place would be lost.
  const log = root.querySelector<HTMLElement>('.thread-layer:not([inert]) .transcript-scroll');
  return !log || log.dataset.loading !== undefined || !isNearBottom(log);
}

interface OfferedActionsOptions {
  threadId: number;
  tabs: TabSet;
  /** The conversation on screen; null for none, undefined while that is not known. */
  conversation: number | null | undefined;
  /** Whether the thread is read and seen. */
  isReady: boolean;
  /** What holds the thread. */
  root: RefObject<HTMLElement | null>;
}

/**
 * Puts "confirmations" and "to-dos" beside the conversations when something new waits in the thread or its sub-threads.
 * Neither the focus nor what is looked at moves, and closing a tab holds until something else waits.
 */
export function useOfferedActions({ threadId, tabs, conversation, isReady, root }: OfferedActionsOptions): void {
  const list = useWaitingList();
  const narrow = useIsMobile();
  const offered = readOffered(threadId);
  const offer = list && isReady && conversation !== undefined ? offerOf(list, threadId, offered) : null;
  /** Nothing to do while this stays the same. */
  const pending = offer && offer.lists.length > 0 ? offer.seen.join() : null;
  const latest = useRef({ offer, tabs, conversation, narrow });
  latest.current = { offer, tabs, conversation, narrow };

  // What left is forgotten at once, so that it is new when it comes back.
  const forgot = offer !== null && offer.lists.length === 0 && offered.some((key) => !offer.seen.includes(key));
  useEffect(() => {
    if (forgot) writeOffered(threadId, latest.current.offer!.seen);
  }, [threadId, forgot]);

  useEffect(() => {
    if (pending === null) return undefined;
    const attempt = (): boolean => {
      const { offer: now, tabs: set, conversation: shown, narrow: isPhone } = latest.current;
      const anchor = `conversations:${threadId}`;
      const layout = set.layout.root;
      // A phone gets no pane made: turned on its side it would show two narrow ones. A pane that is there takes a tab without
      // moving anything.
      const moves = !isPhone && !neighborPane(layout, findPaneByTab(layout, anchor)!.id, 'right');
      if (moves && (!root.current || isBusy(root.current, shown !== null))) return false;
      for (const kind of now!.lists) set.offer('thread-actions', { threadId, list: kind }, anchor, !isPhone);
      writeOffered(threadId, now!.seen);
      return true;
    };
    if (attempt()) return undefined;
    const timer = setInterval(() => { if (attempt()) clearInterval(timer); }, RETRY_MS);
    return () => clearInterval(timer);
  }, [threadId, pending, root]);
}
