import { useEffect, useRef, type RefObject } from 'react';
import { CLICK_WAIT_MS } from '../../hooks/useHeldStill';
import { useIsMobile } from '../../hooks/useIsMobile';
import { isEditableTarget, isSpaceActivatable } from '../../lib/hotkeys/editable';
import { isNearBottom } from '../transcript/scrollFollow';
import { useWaitingList } from '../actions/useWaitingItems';
import { hasOpenOverlay } from '../ui/overlayLogic';
import { findPaneByTab } from '../../hooks/paneLayoutTree';
import { neighborPane } from '../frame/next/tabs/tabsState';
import type { TabSet } from '../frame/next/tabs/useNextTabs';
import { offerOf, readOffered, writeOffered } from './offeredActionsStorage';

/** How often it is looked again while the person is in the middle of something. */
const RETRY_MS = 500;

/** The conversations, each with its cards and its input. */
const CONVERSATION = '.thread-layer';

const isDialogOpen = (): boolean => hasOpenOverlay() || document.querySelector('[role="menu"]') !== null
  // A sheet that is closed stays in the page, and is inert.
  || [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some((dialog) => dialog.closest('[inert]') === null);

/** Whether making the conversations narrower now would take something from the person. */
function isBusy(root: HTMLElement, hasConversation: boolean): boolean {
  const focused = document.activeElement;
  if (focused && root.contains(focused)) {
    // Typing, a conversion of an IME included.
    if (isEditableTarget(focused)) return true;
    // A button or a choice of a conversation: the next key would press what has moved.
    if (focused.closest(CONVERSATION) && isSpaceActivatable(focused)) return true;
  }
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) return true;
  if (isDialogOpen()) return true;
  if (!hasConversation) return false;
  // Read at its end, which a narrower column keeps; anywhere else the place would be lost.
  const log = root.querySelector<HTMLElement>(`${CONVERSATION}:not([inert]) .transcript-scroll`);
  return !log || log.dataset.loading !== undefined || !isNearBottom(log);
}

/** Whether something in a conversation is being pressed: its click is still to come, on what is there now. */
function usePressInConversation(root: RefObject<HTMLElement | null>): RefObject<boolean> {
  const pressed = useRef(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(timer);
      pressed.current = false;
    };
    const releaseAfter = (ms: number) => () => {
      if (!pressed.current) return;
      clearTimeout(timer);
      timer = setTimeout(release, ms);
    };
    const press = (event: Event) => {
      const target = event.target as Element;
      if (!root.current?.contains(target) || !target.closest(CONVERSATION)) return;
      clearTimeout(timer);
      pressed.current = true;
    };
    const listeners: [string, (event: Event) => void][] = [
      ['pointerdown', press],
      ['pointerup', releaseAfter(CLICK_WAIT_MS)],
      // Once the click has been handled.
      ['click', releaseAfter(0)],
      ['pointercancel', release],
    ];
    for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
    window.addEventListener('blur', release);
    return () => {
      clearTimeout(timer);
      for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
      window.removeEventListener('blur', release);
    };
  }, [root]);
  return pressed;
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
  const pressed = usePressInConversation(root);
  const anchor = `conversations:${threadId}`;
  // The conversations' tab is in front in its pane (on a phone, which has one row, of the thread).
  const seesConversation = narrow ? tabs.activeId === anchor : findPaneByTab(tabs.layout.root, anchor)!.activeTabId === anchor;
  const offered = readOffered(threadId);
  const offer = list && isReady && conversation !== undefined
    ? offerOf(list, threadId, offered, seesConversation ? conversation : null) : null;
  const latest = useRef({ offer, tabs, conversation, narrow });
  latest.current = { offer, tabs, conversation, narrow };

  // What left is forgotten at once, whether or not something is put.
  const remembered = offer && JSON.stringify(offer.kept);
  const stored = JSON.stringify(offered);
  useEffect(() => {
    if (remembered !== null && remembered !== stored) writeOffered(threadId, latest.current.offer!.kept);
  }, [threadId, remembered, stored]);

  /** Nothing to do while this stays the same. */
  const pending = offer && offer.lists.length > 0 ? JSON.stringify([offer.lists, offer.put, stored]) : null;
  useEffect(() => {
    if (pending === null) return undefined;
    const attempt = (): boolean => {
      const { offer: now, tabs: set, conversation: shown, narrow: isPhone } = latest.current;
      const layout = set.layout.root;
      // A phone gets no pane made: turned on its side it would show two narrow ones. A pane that is there takes a tab without
      // moving anything.
      const moves = !isPhone && !neighborPane(layout, findPaneByTab(layout, anchor)!.id, 'right');
      if (moves && (pressed.current || !root.current || isBusy(root.current, shown !== null))) return false;
      for (const kind of now!.lists) set.offer('thread-actions', { threadId, list: kind }, anchor, !isPhone);
      writeOffered(threadId, now!.put);
      return true;
    };
    if (attempt()) return undefined;
    const timer = setInterval(() => { if (attempt()) clearInterval(timer); }, RETRY_MS);
    return () => clearInterval(timer);
  }, [threadId, pending, root]);
}
