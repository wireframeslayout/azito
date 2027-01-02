import { useEffect, useRef, useState, type RefObject } from 'react';
import { CLICK_WAIT_MS } from '../../hooks/useHeldStill';
import { useIsMobile } from '../../hooks/useIsMobile';
import { isEditableTarget, isSpaceActivatable } from '../../lib/hotkeys/editable';
import { isNearBottom } from '../transcript/scrollFollow';
import { itemKey, type WaitingRead } from '../actions/actionTypes';
import { useWaitingList } from '../actions/useWaitingItems';
import { hasOpenOverlay } from '../ui/overlayLogic';
import { findPaneByTab } from '../../hooks/paneLayoutTree';
import { neighborPane } from '../frame/next/tabs/tabsState';
import type { TabSet } from '../frame/next/tabs/useNextTabs';
import { offerOf, readOffered, writeOffered } from './offeredActionsStorage';
import type { ShownCards } from './useShownCards';

/** How often it is looked again while the person is in the middle of something. */
const RETRY_MS = 500;
/** An empty field is left this long after it was pressed or typed in: the person may be about to write in it. */
const TOUCH_WAIT_MS = 1000;
/** A request is given this long to have its card drawn: the conversation may hear of it after the list does. */
const CARD_WAIT_MS = 2000;

/** The conversations, each with its cards and its input. */
const CONVERSATION = '.thread-layer';

const isDialogOpen = (): boolean => hasOpenOverlay() || document.querySelector('[role="menu"]') !== null
  // A sheet that is closed stays in the page, and is inert.
  || [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some((dialog) => dialog.closest('[inert]') === null);

/** What the person is doing in the thread at this moment. */
interface Hands {
  /** Something in a conversation is being pressed: its click is still to come, on what is there now. */
  pressed: boolean;
  /** An IME is converting. */
  composing: boolean;
  /** When a field was last pressed or typed in. */
  touchedAt: number;
}

/** A field with nothing written in it. A terminal's is always empty, and is not one. */
function isEmptyField(field: Element): boolean {
  if (field.closest('.xterm')) return false;
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) return field.value === '';
  return field instanceof HTMLElement && field.isContentEditable && field.textContent === '';
}

/** Whether making the conversations narrower now would take something from the person. */
function isBusy(root: HTMLElement, hasConversation: boolean, hands: Hands): boolean {
  if (hands.pressed) return true;
  const focused = document.activeElement;
  if (focused && root.contains(focused)) {
    if (isEditableTarget(focused)) {
      if (!isEmptyField(focused) || hands.composing || Date.now() - hands.touchedAt < TOUCH_WAIT_MS) return true;
      // A button or a choice of a conversation: the next key would press what has moved.
    } else if (focused.closest(CONVERSATION) && isSpaceActivatable(focused)) return true;
  }
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) return true;
  if (isDialogOpen()) return true;
  if (!hasConversation) return false;
  // Read at its end, which a narrower column keeps; anywhere else the place would be lost.
  const log = root.querySelector<HTMLElement>(`${CONVERSATION}:not([inert]) .transcript-scroll`);
  return !log || log.dataset.loading !== undefined || !isNearBottom(log);
}

function useHands(root: RefObject<HTMLElement | null>): RefObject<Hands> {
  const hands = useRef<Hands>({ pressed: false, composing: false, touchedAt: 0 });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inThread = (event: Event): Element | null => {
      const target = event.target as Element;
      return root.current?.contains(target) ? target : null;
    };
    const release = () => {
      clearTimeout(timer);
      hands.current.pressed = false;
    };
    const releaseAfter = (ms: number) => () => {
      if (!hands.current.pressed) return;
      clearTimeout(timer);
      timer = setTimeout(release, ms);
    };
    const touch = (event: Event) => {
      const target = inThread(event);
      if (target && isEditableTarget(target)) hands.current.touchedAt = Date.now();
    };
    const press = (event: Event) => {
      touch(event);
      if (!inThread(event)?.closest(CONVERSATION)) return;
      clearTimeout(timer);
      hands.current.pressed = true;
    };
    const listeners: [string, (event: Event) => void][] = [
      ['pointerdown', press],
      ['pointerup', releaseAfter(CLICK_WAIT_MS)],
      // Once the click has been handled.
      ['click', releaseAfter(0)],
      ['pointercancel', release],
      ['keydown', touch],
      ['input', touch],
      ['compositionstart', () => { hands.current.composing = true; }],
      ['compositionend', () => { hands.current.composing = false; }],
    ];
    for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
    window.addEventListener('blur', release);
    return () => {
      clearTimeout(timer);
      for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
      window.removeEventListener('blur', release);
    };
  }, [root]);
  return hands;
}

const requestKey = (requestId: number): string => itemKey({ source: 'session_request', itemId: String(requestId) });

/**
 * The requests not to be put for now: those whose card is on screen, to be answered there, and those just arrived, whose card
 * may be about to be drawn. Which conversation a request is of says nothing: only a card that is drawn does.
 */
function useWithheld(list: WaitingRead | null, cards: ShownCards): () => ReadonlySet<string> {
  const arrivedAt = useRef(new Map<string, number>());
  const [waited, setWaited] = useState(0);
  const requests = (list?.items ?? []).filter((item) => item.source === 'session_request').map(itemKey);
  // The same for the same input but for the time, so it can be noted while drawing.
  for (const key of requests) if (!arrivedAt.current.has(key)) arrivedAt.current.set(key, Date.now());
  const justArrived = () => requests.filter((key) => Date.now() - arrivedAt.current.get(key)! < CARD_WAIT_MS);
  const due = Math.min(...justArrived().map((key) => arrivedAt.current.get(key)! + CARD_WAIT_MS));
  useEffect(() => {
    if (due === Infinity) return undefined;
    const timer = setTimeout(() => setWaited((times) => times + 1), due - Date.now());
    return () => clearTimeout(timer);
  }, [due, waited]);
  return () => new Set([...[...cards.live.current.keys()].map(requestKey), ...justArrived()]);
}

interface OfferedActionsOptions {
  threadId: number;
  tabs: TabSet;
  /** The conversation on screen; null for none, undefined while that is not known. */
  conversation: number | null | undefined;
  /** The cards the conversations have on screen. */
  cards: ShownCards;
  /** Whether the thread is read and seen. */
  isReady: boolean;
  /** What holds the thread. */
  root: RefObject<HTMLElement | null>;
}

/**
 * Puts "confirmations" and "to-dos" beside the conversations when something new waits in the thread or its sub-threads.
 * Neither the focus nor what is looked at moves, and closing a tab holds until something else waits.
 */
export function useOfferedActions({ threadId, tabs, conversation, cards, isReady, root }: OfferedActionsOptions): void {
  const list = useWaitingList();
  const narrow = useIsMobile();
  const hands = useHands(root);
  const withheld = useWithheld(list, cards);
  const offered = readOffered(threadId);
  const offer = list && isReady && conversation !== undefined ? offerOf(list, threadId, offered, withheld()) : null;
  const latest = useRef({ list, offer, withheld, tabs, conversation, narrow });
  latest.current = { list, offer, withheld, tabs, conversation, narrow };

  // What left is forgotten at once, whether or not something is put.
  const remembered = offer && JSON.stringify(offer.kept);
  const stored = JSON.stringify(offered);
  useEffect(() => {
    if (remembered !== null && remembered !== stored) writeOffered(threadId, latest.current.offer!.kept);
  }, [threadId, remembered, stored]);

  /** Nothing to do while this stays the same. */
  const pending = offer && offer.lists.length > 0 ? JSON.stringify([offer.lists, offer.put, stored, cards.version]) : null;
  useEffect(() => {
    if (pending === null) return undefined;
    const anchor = `conversations:${threadId}`;
    const attempt = (): boolean => {
      const { list: read, withheld: heldBack, tabs: set, conversation: shown, narrow: isPhone } = latest.current;
      // Asked anew: a card drawn with this very drawing has told of itself since.
      const now = offerOf(read!, threadId, readOffered(threadId), heldBack());
      if (now.lists.length === 0) return false;
      const layout = set.layout.root;
      // A phone gets no pane made: turned on its side it would show two narrow ones. A pane that is there takes a tab without
      // moving anything.
      const moves = !isPhone && !neighborPane(layout, findPaneByTab(layout, anchor)!.id, 'right');
      if (moves && (!root.current || isBusy(root.current, shown !== null, hands.current))) return false;
      for (const kind of now.lists) set.offer('thread-actions', { threadId, list: kind }, anchor, !isPhone);
      writeOffered(threadId, now.put);
      return true;
    };
    if (attempt()) return undefined;
    const timer = setInterval(() => { if (attempt()) clearInterval(timer); }, RETRY_MS);
    return () => clearInterval(timer);
  }, [threadId, pending, root]);
}
