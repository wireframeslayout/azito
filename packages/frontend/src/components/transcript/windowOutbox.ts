import { useCallback, useSyncExternalStore } from 'react';
import { TEXT_SEPARATOR, type Submitted } from '../../lib/chatOutbox';
import type { RecordedEntry } from './useTranscriptFeed';
import {
  acceptEcho,
  addKnownToEcho,
  markEchoUnknown,
  nextEchoQuietAt,
  queuedEcho,
  quietEchoes,
  reconcileEchoes,
  startEcho,
  withoutConversationEchoes,
  type WindowEcho,
} from './windowEcho';

/** How long a message waits for the record read just before it is sent; then it goes with what is known so far. */
export const READ_BEFORE_SEND_TIMEOUT_MS = 2000;

/** What became of one request to type a message into the window. */
export type SendOutcome = { kind: 'accepted' } | { kind: 'refused'; error: string } | { kind: 'unknown' };

/** Text given back to the input of the window, and why (null: taken back by the person, no reason to show). */
export interface OutboxReturn {
  text: string;
  error: string | null;
}

export interface WindowOutboxSnapshot {
  /** Provisional messages, in the order written: queued, sending, sent, unknown. */
  echoes: readonly WindowEcho[];
  /** Text that could not be sent, waiting for an input of this window to take it. */
  returns: readonly OutboxReturn[];
}

/** Where a message's record knowledge comes from: the parent conversation's feed, while it is on screen. */
export interface WindowOutboxReader {
  /** IDs the feed has read; null until its first read has succeeded. */
  knownKeys: () => ReadonlySet<string> | null;
  /** Reads what came in now; `capture` gets the IDs known after that read, before they are rendered. */
  readNow: (capture?: (keys: ReadonlySet<string>) => void) => Promise<boolean>;
}

export interface WindowSendRequest {
  text: string;
  /** Calls window-input and says what became of it. */
  send: () => Promise<SendOutcome>;
  /** Why messages behind one whose outcome is unknown were not sent. */
  blockedReason: string;
}

interface QueuedSend {
  localId: string;
  request: WindowSendRequest;
  resolve: (outcome: Submitted) => void;
}

interface Box {
  echoes: WindowEcho[];
  items: QueuedSend[];
  returns: OutboxReturn[];
  /** Recorded IDs already looked at (matched or not), so they are never matched again. */
  handled: Set<string>;
  conversation: string | null;
  reader: WindowOutboxReader | null;
  /** IDs known when no reader is on screen (e.g. while a subagent is shown). */
  cachedKnown: ReadonlySet<string> | null;
  pumping: boolean;
  listeners: Set<() => void>;
  snapshot: WindowOutboxSnapshot;
  quietTimer: ReturnType<typeof setTimeout> | null;
}

const EMPTY_SNAPSHOT: WindowOutboxSnapshot = { echoes: [], returns: [] };

const boxes = new Map<number, Box>();
let nextLocalId = 0;

function boxOf(windowId: number): Box {
  let box = boxes.get(windowId);
  if (!box) {
    box = {
      echoes: [],
      items: [],
      returns: [],
      handled: new Set(),
      conversation: null,
      reader: null,
      cachedKnown: null,
      pumping: false,
      listeners: new Set(),
      snapshot: EMPTY_SNAPSHOT,
      quietTimer: null,
    };
    boxes.set(windowId, box);
  }
  return box;
}

function maybeRemove(windowId: number): void {
  const box = boxes.get(windowId);
  if (!box) return;
  if (
    box.listeners.size > 0
    || box.reader !== null
    || box.pumping
    || box.items.length > 0
    || box.echoes.length > 0
    || box.returns.length > 0
  ) return;
  if (box.quietTimer !== null) {
    clearTimeout(box.quietTimer);
    box.quietTimer = null;
  }
  boxes.delete(windowId);
}

function scheduleQuiet(windowId: number, box: Box): void {
  if (box.quietTimer !== null) {
    clearTimeout(box.quietTimer);
    box.quietTimer = null;
  }
  const at = nextEchoQuietAt(box.echoes);
  if (at === null) return;
  box.quietTimer = setTimeout(() => {
    box.quietTimer = null;
    if (boxes.get(windowId) !== box) return;
    const next = quietEchoes(box.echoes, Date.now());
    if (next !== box.echoes) {
      box.echoes = [...next];
      publish(windowId, box);
      maybeRemove(windowId);
    } else {
      scheduleQuiet(windowId, box);
    }
  }, Math.max(0, at - Date.now()));
}

function publish(windowId: number, box: Box): void {
  box.snapshot = { echoes: box.echoes, returns: box.returns };
  scheduleQuiet(windowId, box);
  for (const listener of [...box.listeners]) listener();
}

export function subscribeWindowOutbox(windowId: number, listener: () => void): () => void {
  const box = boxOf(windowId);
  box.listeners.add(listener);
  return () => {
    box.listeners.delete(listener);
    maybeRemove(windowId);
  };
}

export function getWindowOutboxSnapshot(windowId: number): WindowOutboxSnapshot {
  return boxes.get(windowId)?.snapshot ?? EMPTY_SNAPSHOT;
}

/** The window's outbox as the view reads it. */
export function useWindowOutbox(windowId: number): WindowOutboxSnapshot {
  const subscribe = useCallback((listener: () => void) => subscribeWindowOutbox(windowId, listener), [windowId]);
  const getSnapshot = useCallback(() => getWindowOutboxSnapshot(windowId), [windowId]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** The parent conversation on screen: its feed supplies the IDs known before sending. */
export function attachWindowOutboxReader(windowId: number, reader: WindowOutboxReader): () => void {
  const box = boxOf(windowId);
  box.reader = reader;
  const known = reader.knownKeys();
  if (known !== null) box.cachedKnown = new Set(known);
  return () => {
    if (box.reader !== reader) return;
    const last = reader.knownKeys();
    if (last !== null) box.cachedKnown = new Set(last);
    box.reader = null;
    maybeRemove(windowId);
  };
}

/** A different conversation in this window (`/clear`, another session): its finished bubbles go, queued sends stay. */
export function enterConversation(windowId: number, conversation: string): void {
  const box = boxOf(windowId);
  if (box.conversation === conversation) return;
  const hadConversation = box.conversation !== null;
  box.conversation = conversation;
  box.handled = new Set();
  box.cachedKnown = null;
  if (hadConversation) box.echoes = [...withoutConversationEchoes(box.echoes)];
  publish(windowId, box);
  maybeRemove(windowId);
}

function joinText(items: readonly QueuedSend[]): string {
  return items.map((item) => item.request.text).join(TEXT_SEPARATOR);
}

function addReturn(windowId: number, box: Box, text: string, error: string | null): void {
  box.returns = [...box.returns, { text, error }];
  publish(windowId, box);
}

async function prepareSending(windowId: number, box: Box, item: QueuedSend): Promise<void> {
  const reader = box.reader;
  if (!reader) return;
  let accepting = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const apply = (keys: ReadonlySet<string>): void => {
    const next = addKnownToEcho(box.echoes, item.localId, keys);
    if (next === box.echoes) return;
    box.echoes = [...next];
    publish(windowId, box);
  };
  const capture = (keys: ReadonlySet<string>): void => {
    if (!accepting || boxes.get(windowId) !== box) return;
    apply(keys);
  };
  const read = Promise.resolve()
    .then(() => reader.readNow(capture))
    .then(() => false, () => false);
  const timedOut = await Promise.race([
    read,
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), READ_BEFORE_SEND_TIMEOUT_MS);
    }),
  ]);
  if (timer !== null) clearTimeout(timer);
  if (!timedOut && boxes.get(windowId) === box) {
    const known = box.reader !== null ? box.reader.knownKeys() : box.cachedKnown;
    if (known !== null) apply(known);
  }
  // A read that ends after this point must not count as known before sending.
  accepting = false;
}

async function pump(windowId: number, box: Box): Promise<void> {
  if (box.pumping) return;
  box.pumping = true;
  try {
    while (box.items.length > 0) {
      const item = box.items[0]!;
      const knownAtStart = box.reader !== null ? box.reader.knownKeys() : box.cachedKnown;
      box.echoes = startEcho(box.echoes, item.localId, knownAtStart, Date.now());
      publish(windowId, box);
      await prepareSending(windowId, box, item);
      let outcome: SendOutcome;
      try {
        outcome = await item.request.send();
      } catch {
        outcome = { kind: 'unknown' };
      }
      if (outcome.kind === 'accepted') {
        box.items.shift();
        box.echoes = acceptEcho(box.echoes, item.localId, Date.now());
        publish(windowId, box);
        item.resolve(null);
        const reader = box.reader;
        if (reader !== null) void reader.readNow().catch(() => {});
        continue;
      }
      if (outcome.kind === 'refused') {
        const drained = box.items.splice(0);
        const ids = new Set(drained.map((other) => other.localId));
        box.echoes = box.echoes.filter((echo) => !ids.has(echo.localId));
        for (const other of drained) other.resolve('returned');
        addReturn(windowId, box, joinText(drained), outcome.error);
        return;
      }
      // Whether it arrived is not known: not sent again, and nothing behind it is sent.
      box.items.shift();
      box.echoes = markEchoUnknown(box.echoes, item.localId);
      publish(windowId, box);
      item.resolve(null);
      const behind = box.items.splice(0);
      if (behind.length > 0) {
        const ids = new Set(behind.map((other) => other.localId));
        box.echoes = box.echoes.filter((echo) => !ids.has(echo.localId));
        for (const other of behind) other.resolve('returned');
        addReturn(windowId, box, joinText(behind), behind[0]!.request.blockedReason);
      }
      return;
    }
  } finally {
    box.pumping = false;
    publish(windowId, box);
    maybeRemove(windowId);
  }
}

/**
 * Puts a message into the window's sending column and returns what became of it. Messages go out one at a time in the
 * order written, even across views (terminal/chat, subagent round trips, window switches). A refusal, or an outcome not
 * known, stops the ones behind it and puts their text into the window's returns for the input that is on screen next.
 */
export function submitWindowMessage(windowId: number, request: WindowSendRequest): Promise<Submitted> {
  const box = boxOf(windowId);
  const localId = `echo-${++nextLocalId}`;
  box.echoes = [...box.echoes, queuedEcho(localId, request.text, Date.now())];
  const outcome = new Promise<Submitted>((resolve) => {
    box.items.push({ localId, request, resolve });
  });
  publish(windowId, box);
  void pump(windowId, box);
  return outcome;
}

/** Matches provisional bubbles with what the parent conversation's feed now has (queued ones are left alone). */
export function reconcileWindowOutbox(windowId: number, recorded: readonly RecordedEntry[]): void {
  const box = boxes.get(windowId);
  if (!box) return;
  const result = reconcileEchoes(box.echoes, box.handled, recorded, Date.now());
  box.handled = new Set(result.handled);
  const changed = result.echoes.length !== box.echoes.length
    || result.echoes.some((echo, index) => echo !== box.echoes[index]);
  if (changed) {
    box.echoes = [...result.echoes];
    publish(windowId, box);
  }
  maybeRemove(windowId);
}

export function dismissEcho(windowId: number, localId: string): void {
  const box = boxes.get(windowId);
  if (!box || !box.echoes.some((echo) => echo.localId === localId)) return;
  box.echoes = box.echoes.filter((echo) => echo.localId !== localId);
  publish(windowId, box);
  maybeRemove(windowId);
}

/** An unknown bubble taken back: its text goes into the window's returns for the input on screen. */
export function restoreUnknownEcho(windowId: number, localId: string): void {
  const box = boxes.get(windowId);
  const echo = box?.echoes.find((item) => item.localId === localId && item.state === 'unknown');
  if (!box || !echo) return;
  box.echoes = box.echoes.filter((item) => item.localId !== localId);
  box.returns = [...box.returns, { text: echo.text, error: null }];
  publish(windowId, box);
  maybeRemove(windowId);
}

/** The input that is on screen takes what was returned, in written order. */
export function takeReturns(windowId: number): OutboxReturn[] {
  const box = boxes.get(windowId);
  if (!box || box.returns.length === 0) return [];
  const taken = [...box.returns];
  box.returns = [];
  publish(windowId, box);
  maybeRemove(windowId);
  return taken;
}

/** For tests: as after a reload of the page (nothing is kept). */
export function resetWindowOutboxes(): void {
  for (const box of boxes.values()) {
    if (box.quietTimer !== null) clearTimeout(box.quietTimer);
  }
  boxes.clear();
  nextLocalId = 0;
}
