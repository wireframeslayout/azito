// The text being written in chat inputs: one per key in this browser tab, whichever inputs show it. Inputs hold no
// text; every change is made here. localStorage is a copy, read once when a key is first asked for.
import { useCallback, useSyncExternalStore } from 'react';
import { appendPaths } from '../../lib/windowAttachment';
import { TEXT_SEPARATOR } from '../../lib/chatOutbox';
import { clearDraft, loadDraft, saveDraft } from './transcriptDrafts';
import { followSpan, withoutSpan, type Span } from './sentSpan';

const WRITE_DELAY_MS = 300;

export interface ComposerDraft {
  text: string;
  /** A send has no answer yet: no input of this key sends. */
  sending: boolean;
  sendError: string | null;
  /** The text came from the backup and that has not been pointed out long enough yet. */
  restored: boolean;
}

interface Entry {
  draft: ComposerDraft;
  listeners: Set<() => void>;
  /** The text differs from what was last written to the backup. */
  unwritten: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** Where the text of the unanswered send stands (null once edited), and what takes its place. */
  sent: { span: Span | null; rest: string } | null;
  /** Paths of uploads that ended while the text could not be changed. */
  paths: string[];
  uploads: number;
  /** Inputs converting text with an IME: nothing else changes the text meanwhile. */
  composing: number;
  deferred: (() => void)[];
}

const entries = new Map<string, Entry>();

function entryOf(key: string): Entry {
  const found = entries.get(key);
  if (found) return found;
  const text = loadDraft(key);
  const entry: Entry = {
    draft: { text, sending: false, sendError: null, restored: text !== '' },
    listeners: new Set(), unwritten: false, timer: null, sent: null, paths: [], uploads: 0, composing: 0, deferred: [],
  };
  entries.set(key, entry);
  return entry;
}

function update(entry: Entry, change: Partial<ComposerDraft>): void {
  entry.draft = { ...entry.draft, ...change };
  for (const listener of [...entry.listeners]) listener();
}

/** Writes the backup now. One that fails is tried again at the next occasion. */
export function saveNow(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  if (entry.timer !== null) clearTimeout(entry.timer);
  entry.timer = null;
  if (entry.unwritten) entry.unwritten = !(entry.draft.text === '' ? clearDraft(key) : saveDraft(key, entry.draft.text));
}

/** Drops an entry that nothing shows or waits for and that the backup holds, after what is happening now is done. */
function releaseWhenIdle(key: string): void {
  queueMicrotask(() => {
    const entry = entries.get(key);
    if (!entry || entry.listeners.size > 0) return;
    saveNow(key);
    const waiting = entry.draft.sending || entry.uploads > 0 || entry.composing > 0 || entry.paths.length > 0 || entry.deferred.length > 0;
    if (entry.unwritten || waiting) return;
    entries.delete(key);
  });
}

function setText(key: string, entry: Entry, text: string, replaced?: Span): void {
  if (entry.sent?.span) entry.sent.span = followSpan(entry.sent.span, entry.draft.text, text, replaced);
  if (text === entry.draft.text) return;
  entry.unwritten = true;
  if (entry.timer !== null) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => saveNow(key), WRITE_DELAY_MS);
  update(entry, { text });
}

/** Runs a change that no input asked for, after the conversion of an IME when one is going on. */
function whenNotComposing(entry: Entry, change: () => void): void {
  if (entry.composing > 0) entry.deferred.push(change);
  else change();
}

function runDeferred(entry: Entry): void {
  for (const change of entry.deferred.splice(0)) change();
}

function addQueuedPaths(key: string, entry: Entry): void {
  if (entry.draft.sending || entry.paths.length === 0) return;
  setText(key, entry, appendPaths(entry.draft.text, entry.paths.splice(0)));
}

export function getDraft(key: string): ComposerDraft {
  return entryOf(key).draft;
}

export function useComposerDraft(key: string): ComposerDraft {
  const subscribe = useCallback((listener: () => void) => {
    const entry = entryOf(key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      saveNow(key);
      releaseWhenIdle(key);
    };
  }, [key]);
  return useSyncExternalStore(subscribe, () => getDraft(key));
}

/** An edit made in an input. `replaced` is what was selected when it was made. */
export function writeDraft(key: string, text: string, replaced?: Span): void {
  setText(key, entryOf(key), text, replaced);
  releaseWhenIdle(key);
}

export function setSendError(key: string, sendError: string | null): void {
  update(entryOf(key), { sendError });
  releaseWhenIdle(key);
}

export function dismissRestored(key: string): void {
  update(entryOf(key), { restored: false });
}

/**
 * Starts a send of what is written now; call the result with the refusal, or null when it was taken. A taken send
 * leaves `rest` where the sent text was, and keeps what was written meanwhile.
 */
export function beginSend(key: string, rest: string): (refusal: string | null) => void {
  const entry = entryOf(key);
  // The answer of an earlier send that waited for a conversion comes first: it has its own sent text to take out.
  runDeferred(entry);
  saveNow(key);
  const sent = { span: { start: 0, end: entry.draft.text.length }, rest };
  entry.sent = sent;
  update(entry, { sending: true, sendError: null });
  return (refusal) => {
    update(entry, { sending: false, sendError: refusal });
    whenNotComposing(entry, () => {
      const span = entry.sent === sent ? entry.sent.span : null;
      if (entry.sent === sent) entry.sent = null;
      if (refusal === null && span) setText(key, entry, withoutSpan(entry.draft.text, span, rest));
      addQueuedPaths(key, entry);
      saveNow(key);
    });
    releaseWhenIdle(key);
  };
}

/** Puts a message that was not sent back in front of what was written since. */
export function giveBack(key: string, restore: string): void {
  const entry = entryOf(key);
  whenNotComposing(entry, () => {
    const current = entry.draft.text;
    setText(key, entry, current.trim() ? `${restore}${TEXT_SEPARATOR}${current}` : restore);
    saveNow(key);
  });
  releaseWhenIdle(key);
}

/** Keeps the key while a file is uploaded for it; call the result when its path has been added, or it has failed. */
export function holdForUpload(key: string): () => void {
  const entry = entryOf(key);
  entry.uploads += 1;
  return () => {
    entry.uploads -= 1;
    releaseWhenIdle(key);
  };
}

/** False while a send or a conversion is going on: a path then waits and follows what is left. */
export function canInsertPath(key: string): boolean {
  const entry = entryOf(key);
  return !entry.draft.sending && entry.composing === 0;
}

/** Adds the path of a stored attachment at the end, where no input puts it at its cursor. */
export function addPath(key: string, path: string): void {
  const entry = entryOf(key);
  entry.paths.push(path);
  whenNotComposing(entry, () => addQueuedPaths(key, entry));
}

export function startComposing(key: string): void {
  entryOf(key).composing += 1;
}

export function endComposing(key: string): void {
  const entry = entryOf(key);
  entry.composing -= 1;
  // A browser may report the converted text once more after this: what waited comes after that.
  setTimeout(() => {
    if (entry.composing > 0) return;
    runDeferred(entry);
    releaseWhenIdle(key);
  });
}

/** For tests: forget every text, as a reload does. */
export function forgetDrafts(): void {
  for (const entry of entries.values()) if (entry.timer !== null) clearTimeout(entry.timer);
  entries.clear();
}

function saveAll(): void {
  for (const key of entries.keys()) saveNow(key);
}

// Before a reload or a closed tab; a phone may not send pagehide, so when the page is hidden too.
window.addEventListener('pagehide', saveAll);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveAll(); });
