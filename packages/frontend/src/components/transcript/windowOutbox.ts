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

/** Text given back to an input of the window, and why (null: taken back by the person, no reason to show). */
export interface OutboxReturn {
  text: string;
  error: string | null;
  /** The input that sent it; while it is visible and writable, it takes the text back before any other. */
  inputId: number | null;
}

export interface WindowOutboxSnapshot {
  /** Provisional messages, in the order written: queued, sending, sent, unknown. */
  echoes: readonly WindowEcho[];
  /** Text that could not be sent, waiting for a visible input of this window to take it. */
  returns: readonly OutboxReturn[];
  /** Why a send was refused or held back, kept until the next send or an edit of an input. */
  refusal: string | null;
}

/** Where a message's record knowledge comes from: a parent conversation's feed while it is on screen. */
export interface WindowOutboxReader {
  /** IDs the feed has read; null until its first read has succeeded. */
  knownKeys: () => ReadonlySet<string> | null;
  /** Reads what came in now; `capture` gets the IDs known after that read, before they are rendered. */
  readNow: (capture?: (keys: ReadonlySet<string>) => void) => Promise<boolean>;
}

/** An input bar of this window, as the outbox sees it when deciding who takes returned text. */
export interface WindowOutboxInput {
  id: number;
  isVisible: boolean;
  isWritable: boolean;
}

export interface WindowSendRequest {
  text: string;
  /** The input bar that wrote it: refused text goes back to it while it is on screen. */
  inputId: number;
  /** Calls window-input and says what became of it. */
  send: () => Promise<SendOutcome>;
  /** Why messages behind one whose outcome is unknown were not sent. */
  blockedReason: string;
}

interface QueuedSend {
  localId: string;
  inputId: number;
  request: WindowSendRequest;
  resolve: (outcome: Submitted) => void;
}

interface Box {
  echoes: WindowEcho[];
  items: QueuedSend[];
  returns: OutboxReturn[];
  refusal: string | null;
  /** Recorded IDs already looked at (matched or not), so they are never matched again. */
  handled: Set<string>;
  conversation: string | null;
  readers: Set<WindowOutboxReader>;
  /** IDs known when no reader is on screen (e.g. while a subagent is shown). */
  cachedKnown: ReadonlySet<string> | null;
  /** Sending echoes that belonged to a conversation this one replaced (decided by their outcome). */
  staleSending: Set<string>;
  /** The input bar that wrote each echo; an unknown one taken back goes to that input first. */
  echoInputs: Map<string, number>;
  inputs: Map<number, WindowOutboxInput>;
  pumping: boolean;
  listeners: Set<() => void>;
  snapshot: WindowOutboxSnapshot;
  quietTimer: ReturnType<typeof setTimeout> | null;
}

const EMPTY_SNAPSHOT: WindowOutboxSnapshot = { echoes: [], returns: [], refusal: null };

const boxes = new Map<number, Box>();
let nextLocalId = 0;
let nextInputId = 0;

function boxOf(windowId: number): Box {
  let box = boxes.get(windowId);
  if (!box) {
    box = {
      echoes: [],
      items: [],
      returns: [],
      refusal: null,
      handled: new Set(),
      conversation: null,
      readers: new Set(),
      cachedKnown: null,
      staleSending: new Set(),
      echoInputs: new Map(),
      inputs: new Map(),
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
    || box.readers.size > 0
    || box.inputs.size > 0
    || box.pumping
    || box.items.length > 0
    || box.echoes.length > 0
    || box.returns.length > 0
    || box.refusal !== null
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
  box.snapshot = { echoes: box.echoes, returns: box.returns, refusal: box.refusal };
  scheduleQuiet(windowId, box);
  for (const listener of [...box.listeners]) listener();
}

export function subscribeWindowOutbox(windowId: number, listener: () => void): () => void {
  const box = boxOf(windowId);
  box.listeners.add(listener);
  return () => {
    if (boxes.get(windowId) !== box) return;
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

/** A fresh id for an input bar of a window. */
export function nextWindowOutboxInputId(): number {
  return ++nextInputId;
}

/** Registers an input bar so the outbox knows whether it is on screen and writable. Returns the detach. */
export function registerWindowOutboxInput(windowId: number, input: WindowOutboxInput): () => void {
  const box = boxOf(windowId);
  box.inputs.set(input.id, input);
  return () => {
    if (boxes.get(windowId) !== box) return;
    if (box.inputs.get(input.id) !== input) return;
    box.inputs.delete(input.id);
    maybeRemove(windowId);
  };
}

function firstVisibleInput(box: Box): WindowOutboxInput | null {
  for (const input of box.inputs.values()) {
    if (input.isVisible && input.isWritable) return input;
  }
  return null;
}

/** The IDs known from all readers (union); null when no reader has read yet. */
function knownKeysOf(box: Box): ReadonlySet<string> | null {
  if (box.readers.size === 0) return box.cachedKnown;
  let union: Set<string> | null = null;
  for (const reader of box.readers) {
    const keys = reader.knownKeys();
    if (keys === null) continue;
    if (union === null) union = new Set(keys);
    else for (const key of keys) union.add(key);
  }
  return union;
}

async function readAll(box: Box): Promise<void> {
  const readers = [...box.readers];
  await Promise.all(readers.map((reader) => Promise.resolve().then(() => reader.readNow()).catch(() => undefined)));
}

/** The parent conversation on screen: its feed supplies the IDs known before sending. */
export function attachWindowOutboxReader(windowId: number, reader: WindowOutboxReader): () => void {
  const box = boxOf(windowId);
  box.readers.add(reader);
  return () => {
    if (boxes.get(windowId) !== box) return;
    if (!box.readers.delete(reader)) return;
    if (box.readers.size === 0) {
      const last = reader.knownKeys();
      box.cachedKnown = last === null ? null : new Set(last);
    }
    maybeRemove(windowId);
  };
}

/** A different conversation in this window (`/clear`, another session): its finished bubbles go, queued and sending ones stay. */
export function enterConversation(windowId: number, conversation: string): void {
  const box = boxOf(windowId);
  if (box.conversation === conversation) return;
  const hadConversation = box.conversation !== null;
  box.conversation = conversation;
  box.handled = new Set();
  box.cachedKnown = null;
  if (hadConversation) {
    box.echoes = [...withoutConversationEchoes(box.echoes)];
    for (const echo of box.echoes) {
      if (echo.state === 'sending') box.staleSending.add(echo.localId);
    }
  }
  publish(windowId, box);
  maybeRemove(windowId);
}

function joinText(items: readonly QueuedSend[]): string {
  return items.map((item) => item.request.text).join(TEXT_SEPARATOR);
}

function addReturn(windowId: number, box: Box, text: string, error: string | null, inputId: number | null): void {
  box.returns = [...box.returns, { text, error, inputId }];
  if (error !== null) box.refusal = error;
  publish(windowId, box);
}

async function prepareSending(windowId: number, box: Box, item: QueuedSend): Promise<void> {
  if (box.readers.size === 0) return;
  let accepting = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stale = (): boolean => boxes.get(windowId) !== box || box.staleSending.has(item.localId);
  const apply = (keys: ReadonlySet<string>): void => {
    if (!accepting || stale()) return;
    const next = addKnownToEcho(box.echoes, item.localId, keys);
    if (next === box.echoes) return;
    box.echoes = [...next];
    publish(windowId, box);
  };
  const reads = [...box.readers].map((reader) => Promise.resolve()
    .then(() => reader.readNow((keys) => { if (box.readers.has(reader)) apply(keys); }))
    .then(() => false, () => false));
  const timedOut = await Promise.race([
    Promise.all(reads).then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), READ_BEFORE_SEND_TIMEOUT_MS);
    }),
  ]);
  if (timer !== null) clearTimeout(timer);
  if (!timedOut && boxes.get(windowId) === box) {
    const known = knownKeysOf(box);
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
      const knownAtStart = knownKeysOf(box);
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
        const wasStale = box.staleSending.delete(item.localId);
        box.items.shift();
        // A message sent to a conversation that was replaced while sending: accepted, it may go.
        box.echoes = wasStale
          ? box.echoes.filter((echo) => echo.localId !== item.localId)
          : acceptEcho(box.echoes, item.localId, Date.now());
        publish(windowId, box);
        item.resolve(null);
        if (box.readers.size > 0) void readAll(box);
        continue;
      }
      if (outcome.kind === 'refused') {
        const drained = box.items.splice(0);
        for (const other of drained) box.staleSending.delete(other.localId);
        const ids = new Set(drained.map((other) => other.localId));
        box.echoes = box.echoes.filter((echo) => !ids.has(echo.localId));
        for (const other of drained) other.resolve('returned');
        addReturn(windowId, box, joinText(drained), outcome.error, drained[0]!.inputId);
        return;
      }
      // Whether it arrived is not known: not sent again, and nothing behind it is sent.
      box.staleSending.delete(item.localId);
      box.items.shift();
      box.echoes = markEchoUnknown(box.echoes, item.localId);
      publish(windowId, box);
      item.resolve(null);
      const behind = box.items.splice(0);
      if (behind.length > 0) {
        for (const other of behind) box.staleSending.delete(other.localId);
        const ids = new Set(behind.map((other) => other.localId));
        box.echoes = box.echoes.filter((echo) => !ids.has(echo.localId));
        for (const other of behind) other.resolve('returned');
        addReturn(windowId, box, joinText(behind), behind[0]!.request.blockedReason, behind[0]!.inputId);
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
 * known, stops the ones behind it and puts their text into the window's returns for a visible input to take.
 */
export function submitWindowMessage(windowId: number, request: WindowSendRequest): Promise<Submitted> {
  const box = boxOf(windowId);
  box.refusal = null;
  const localId = `echo-${++nextLocalId}`;
  box.echoInputs.set(localId, request.inputId);
  box.echoes = [...box.echoes, queuedEcho(localId, request.text, Date.now())];
  const outcome = new Promise<Submitted>((resolve) => {
    box.items.push({ localId, inputId: request.inputId, request, resolve });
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
    const alive = new Set(box.echoes.map((echo) => echo.localId));
    for (const localId of [...box.echoInputs.keys()]) {
      if (!alive.has(localId)) box.echoInputs.delete(localId);
    }
    publish(windowId, box);
  }
  maybeRemove(windowId);
}

export function dismissEcho(windowId: number, localId: string): void {
  const box = boxes.get(windowId);
  if (!box || !box.echoes.some((echo) => echo.localId === localId)) return;
  box.echoes = box.echoes.filter((echo) => echo.localId !== localId);
  box.staleSending.delete(localId);
  box.echoInputs.delete(localId);
  publish(windowId, box);
  maybeRemove(windowId);
}

/** An unknown bubble taken back: its text goes into the window's returns for a visible input to take. */
export function restoreUnknownEcho(windowId: number, localId: string): void {
  const box = boxes.get(windowId);
  const echo = box?.echoes.find((item) => item.localId === localId && item.state === 'unknown');
  if (!box || !echo) return;
  box.echoes = box.echoes.filter((item) => item.localId !== localId);
  box.staleSending.delete(localId);
  const inputId = box.echoInputs.get(localId) ?? null;
  box.echoInputs.delete(localId);
  box.returns = [...box.returns, { text: echo.text, error: null, inputId }];
  publish(windowId, box);
  maybeRemove(windowId);
}

/** The visible input takes what was returned to it (or to no visible input), in written order. */
export function takeReturns(windowId: number, inputId: number): OutboxReturn[] {
  const box = boxes.get(windowId);
  if (!box) return [];
  const caller = box.inputs.get(inputId);
  if (!caller || !caller.isVisible || !caller.isWritable) return [];
  if (box.returns.length === 0) return [];
  const fallback = firstVisibleInput(box);
  const taken: OutboxReturn[] = [];
  const kept: OutboxReturn[] = [];
  for (const item of box.returns) {
    const preferred = item.inputId === null ? null : box.inputs.get(item.inputId);
    const receiver = preferred && preferred.isVisible && preferred.isWritable ? preferred : fallback;
    if (receiver?.id === inputId) taken.push(item);
    else kept.push(item);
  }
  if (taken.length === 0) return [];
  box.returns = kept;
  publish(windowId, box);
  maybeRemove(windowId);
  return taken;
}

/** The person changed an input of this window: the refusal reason belongs to that send no more. */
export function clearWindowOutboxRefusal(windowId: number): void {
  const box = boxes.get(windowId);
  if (!box || box.refusal === null) return;
  box.refusal = null;
  publish(windowId, box);
  maybeRemove(windowId);
}

/** For tests: as after a reload of the page (nothing is kept). */
export function resetWindowOutboxes(): void {
  for (const box of boxes.values()) {
    if (box.quietTimer !== null) clearTimeout(box.quietTimer);
  }
  boxes.clear();
  nextLocalId = 0;
  nextInputId = 0;
}
