// The text and attachments being written in chat inputs: one per key in this browser tab, whichever inputs show it. Inputs hold no
// text; every change is made here. localStorage is a copy, read once when a key is first asked for.
import { useCallback, useSyncExternalStore } from 'react';
import type { AttachmentSpan } from '@azito/shared';
import { TEXT_SEPARATOR } from '../../lib/chatOutbox';
import { composeMessage, splitMessage } from '../../lib/messageAttachments';
import {
  attachmentOfSpan, draftCopyOf, recalledAttachment, sendBlockOf, storedOf,
  type ComposerAttachment, type StoredDraftAttachment, type UploadingAttachment,
} from './composerAttachments';
import { clearDraft, clearHandOver, loadAttachments, loadDraft, loadSentPaths, moveSentPaths, saveAttachments, saveDraft, saveSentPaths } from './transcriptDrafts';
import { followSpan, withoutSpan, type Span } from './sentSpan';
import { textWithoutWord } from './suggestWords';

const WRITE_DELAY_MS = 300;

export const windowDraftKey = (windowId: number): string => `window-${windowId}`;
export const sessionDraftKey = (sessionId: number): string => `session-${sessionId}`;

export interface ComposerDraft {
  text: string;
  /** In the order they were attached. */
  attachments: readonly ComposerAttachment[];
  /**
   * New with every change of the text or of what is attached and every send that starts, never repeated: what was seen under
   * another one is out of date.
   */
  revision: number;
  /** A send has no answer yet: no input of this key sends. */
  sending: boolean;
  sendError: string | null;
  /** Whether the last send may or may not have arrived, and nothing of the draft was changed since. */
  outcomeUnknown: boolean;
  /** It is being moved to another key: nothing is written, attached or sent here meanwhile. */
  handingOver: boolean;
  /** The draft came from the backup and that has not been pointed out long enough yet. */
  restored: boolean;
}

interface Entry {
  draft: ComposerDraft;
  listeners: Set<() => void>;
  /** The draft differs from what was last written to the backup. */
  unwritten: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** Where the text of the unanswered send stands (null once edited), and what takes its place. */
  sent: { span: Span | null; rest: string } | null;
  /** Inputs converting text with an IME: nothing else changes the text meanwhile. */
  composing: number;
  deferred: (() => void)[];
  /** How many hand-overs under way hold it (`lockDraft`). */
  locks: number;
}

const entries = new Map<string, Entry>();
/** Failed uploads of an entry that was let go of: they are written down nowhere, and have still to be shown. */
const unseenFailures = new Map<string, readonly ComposerAttachment[]>();
let lastRevision = 0;
const nextRevision = (): number => ++lastRevision;

function entryOf(key: string): Entry {
  const found = entries.get(key);
  if (found) return found;
  const text = loadDraft(key);
  const recalled = loadAttachments(key).map(recalledAttachment);
  const attachments = [...recalled, ...unseenFailures.get(key) ?? []];
  unseenFailures.delete(key);
  // One that cannot be used is a failure from here on: left in the backup too, it would be there twice next time.
  if (recalled.some((item) => item.status === 'failed')) saveAttachments(key, draftCopyOf(recalled));
  const restored = text !== '' || attachments.length > 0;
  const entry: Entry = {
    draft: { text, attachments, revision: nextRevision(), sending: false, sendError: null, outcomeUnknown: false, handingOver: false, restored },
    listeners: new Set(), unwritten: false, timer: null, sent: null, composing: 0, deferred: [], locks: 0,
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
  if (!entry.unwritten) return;
  const textKept = entry.draft.text === '' ? clearDraft(key) : saveDraft(key, entry.draft.text);
  const attachmentsKept = saveAttachments(key, draftCopyOf(entry.draft.attachments));
  entry.unwritten = !(textKept && attachmentsKept);
}

/**
 * Drops an entry that nothing shows or waits for and that the backup holds, after what is happening now is done: what is
 * shown next time is read again, as another tab may have sent it meanwhile. Pictures are then asked of the hub.
 */
function releaseWhenIdle(key: string): void {
  queueMicrotask(() => {
    const entry = entries.get(key);
    if (!entry || entry.listeners.size > 0) return;
    saveNow(key);
    const uploading = entry.draft.attachments.some((item) => item.status === 'uploading');
    const waiting = entry.draft.sending || entry.draft.outcomeUnknown || uploading || entry.locks > 0 || entry.composing > 0 || entry.deferred.length > 0;
    if (entry.unwritten || waiting) return;
    for (const item of entry.draft.attachments) if (item.previewUrl !== null) URL.revokeObjectURL(item.previewUrl);
    const failures = entry.draft.attachments.filter((item) => item.status === 'failed');
    if (failures.length > 0) unseenFailures.set(key, failures.map((item) => ({ ...item, previewUrl: null })));
    entries.delete(key);
  });
}

function setText(key: string, entry: Entry, text: string, replaced?: Span): void {
  if (entry.sent?.span) entry.sent.span = followSpan(entry.sent.span, entry.draft.text, text, replaced);
  if (text === entry.draft.text) return;
  entry.unwritten = true;
  if (entry.timer !== null) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => saveNow(key), WRITE_DELAY_MS);
  update(entry, { text, revision: nextRevision(), outcomeUnknown: false });
}

/** Runs a change that no input asked for, after the conversion of an IME when one is going on. */
function whenNotComposing(entry: Entry, change: () => void): void {
  if (entry.composing > 0) entry.deferred.push(change);
  else change();
}

function runDeferred(entry: Entry): void {
  for (const change of entry.deferred.splice(0)) change();
}

/** Every change of what is attached: ends the uploads and frees the pictures of those that are no longer there. */
function setAttachments(key: string, entry: Entry, next: readonly ComposerAttachment[]): void {
  for (const item of entry.draft.attachments) {
    if (item.status === 'uploading' && !next.some((other) => other.id === item.id)) item.controller.abort();
    if (item.previewUrl !== null && !next.some((other) => other.previewUrl === item.previewUrl)) URL.revokeObjectURL(item.previewUrl);
  }
  entry.unwritten = true;
  update(entry, { attachments: next, revision: nextRevision(), outcomeUnknown: false });
  saveNow(key);
}

function removeAttachments(key: string, entry: Entry, ids: ReadonlySet<string>): void {
  if (ids.size > 0) setAttachments(key, entry, entry.draft.attachments.filter((item) => !ids.has(item.id)));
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

/** An option chosen for a word of the text: its own text is sent, and what else is written stays. */
export interface ChosenOption {
  value: string;
  /** Where the word it was chosen for stands in `seen`, the text at the time of the choice. */
  word: Span;
  seen: string;
}

interface Taken {
  text: string;
  /** What of the text stays in the input. */
  rest: string;
  /** The attachments that went with it. */
  attached: ReadonlySet<string>;
}

/**
 * What a send takes, read after what waited for a conversion has been put in: a text decided from an earlier drawing of
 * an input would carry a message already sent. Null when there is nothing to send, or what is attached is not ready. An
 * option is sent alone: what is written and attached stays.
 */
function takeText(entry: Entry, option?: ChosenOption): Taken | null {
  if (entry.draft.handingOver) return null;
  if (entry.composing === 0) runDeferred(entry);
  const current = entry.draft.text;
  if (option) {
    const word = followSpan(option.word, option.seen, current);
    return word ? { text: option.value.trim(), rest: textWithoutWord(current, word), attached: new Set() } : null;
  }
  if (sendBlockOf(entry.draft.attachments) !== null) return null;
  const stored = storedOf(entry.draft.attachments);
  const text = composeMessage(current.trim(), stored.map((item) => item.path));
  return text ? { text, rest: '', attached: new Set(stored.map((item) => item.id)) } : null;
}

/**
 * Starts a send; `text` is what to send, and `settle` takes the refusal, or null when it was taken. A taken send removes
 * what was written and attached when it started, leaving what came since. Null when nothing is to be sent, or another send
 * of this key has no answer.
 */
export function beginSend(key: string, option?: ChosenOption): { text: string; settle: (refusal: string | null, unknown?: boolean) => void } | null {
  const entry = entryOf(key);
  if (entry.draft.sending) return null;
  const taken = takeText(entry, option);
  if (!taken) return null;
  saveNow(key);
  const sent = { span: { start: 0, end: entry.draft.text.length }, rest: taken.rest };
  entry.sent = sent;
  update(entry, { sending: true, sendError: null, outcomeUnknown: false, revision: nextRevision() });
  const settle = (refusal: string | null, unknown = false) => {
    update(entry, { sending: false, sendError: refusal, outcomeUnknown: unknown });
    whenNotComposing(entry, () => {
      const span = entry.sent === sent ? entry.sent.span : null;
      if (entry.sent === sent) entry.sent = null;
      if (refusal === null) {
        if (span) setText(key, entry, withoutSpan(entry.draft.text, span, sent.rest));
        removeAttachments(key, entry, taken.attached);
      }
      saveNow(key);
    });
    releaseWhenIdle(key);
  };
  return { text: taken.text, settle };
}

/** For a send that nobody waits on in the input: what it takes leaves the draft at once. */
export function takeForSubmit(key: string, option?: ChosenOption): string | null {
  const entry = entryOf(key);
  const taken = takeText(entry, option);
  if (!taken) return null;
  saveSentPaths(key, storedOf(entry.draft.attachments).filter((item) => taken.attached.has(item.id)).map((item) => item.path));
  setText(key, entry, taken.rest);
  removeAttachments(key, entry, taken.attached);
  update(entry, { sendError: null });
  // At once: a reload right now must not bring the sent text back.
  saveNow(key);
  return taken.text;
}

/**
 * Puts messages that were not sent back in front of what was written and attached since. What went out as an attachment
 * becomes one again; a path the person wrote stays in the text.
 */
export function giveBack(key: string, messages: readonly string[]): void {
  const entry = entryOf(key);
  const sent = new Set(loadSentPaths(key));
  const parts = messages.map((message) => splitMessage(message, (span) => sent.has(span.path)));
  const text = parts.map((part) => part.text).filter((part) => part !== '').join(TEXT_SEPARATOR);
  const attached = parts.flatMap((part) => part.attachments).map(attachmentOfSpan);
  whenNotComposing(entry, () => {
    const current = entry.draft.text;
    if (text !== '') setText(key, entry, current.trim() ? `${text}${TEXT_SEPARATOR}${current}` : text);
    if (attached.length > 0) setAttachments(key, entry, [...attached, ...entry.draft.attachments]);
    saveNow(key);
  });
  releaseWhenIdle(key);
}

/**
 * Puts the attachments of an earlier message in place of the uploaded ones (those on their way stay), and gives the rest of
 * that message, for the input to write. `accept` says which paths of it are attachments of this conversation.
 */
export function recallAttachments(key: string, message: string, accept: (span: AttachmentSpan) => boolean): string {
  const entry = entryOf(key);
  const { text, attachments } = splitMessage(message, accept);
  const others = entry.draft.attachments.filter((item) => item.status !== 'stored');
  if (attachments.length > 0 || others.length !== entry.draft.attachments.length) {
    setAttachments(key, entry, [...attachments.map(attachmentOfSpan), ...others]);
  }
  return text;
}

export function addUploads(key: string, uploads: readonly UploadingAttachment[]): void {
  const entry = entryOf(key);
  setAttachments(key, entry, [...entry.draft.attachments, ...uploads]);
}

export function removeAttachment(key: string, id: string): void {
  removeAttachments(key, entryOf(key), new Set([id]));
  releaseWhenIdle(key);
}

/** An upload that ended, stored or failed. Nothing happens for one that has been removed. */
export function endUpload(key: string, id: string, end: (upload: UploadingAttachment) => ComposerAttachment): void {
  const entry = entryOf(key);
  if (entry.draft.attachments.some((item) => item.id === id)) {
    setAttachments(key, entry, entry.draft.attachments.map((item) => (item.id === id && item.status === 'uploading' ? end(item) : item)));
  }
  releaseWhenIdle(key);
}

/** What says more about an attachment without changing what would be sent: the `revision` stays. */
function patchAttachment(key: string, id: string, patch: (item: ComposerAttachment) => ComposerAttachment): void {
  const entry = entryOf(key);
  const next = entry.draft.attachments.map((item) => (item.id === id ? patch(item) : item));
  if (next.some((item, index) => item !== entry.draft.attachments[index])) update(entry, { attachments: next });
}

export function setUploadProgress(key: string, id: string, progress: number): void {
  patchAttachment(key, id, (item) => (item.status === 'uploading' ? { ...item, progress } : item));
}

/** What asking the hub for a file said. `size` is learnt from the bytes. */
export function setAttachmentCheck(key: string, id: string, check: StoredDraftAttachment['check'], size: number | null): void {
  patchAttachment(key, id, (item) => (
    item.status === 'stored' && (item.check !== check || (size !== null && item.size !== size))
      ? { ...item, check, size: size ?? item.size }
      : item
  ));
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

/** Why the draft of a key cannot be handed over now; null: nothing of it is on its way. */
export function draftHoldOf(key: string): 'uploading' | 'sending' | 'unknown' | null {
  const { attachments, sending, outcomeUnknown } = entryOf(key).draft;
  releaseWhenIdle(key);
  if (attachments.some((item) => item.status === 'uploading')) return 'uploading';
  if (sending) return 'sending';
  return outcomeUnknown ? 'unknown' : null;
}

/** Stops the inputs of a key while its draft is being handed over; call what it returns when that has ended. */
export function lockDraft(key: string): () => void {
  const entry = entryOf(key);
  entry.locks += 1;
  update(entry, { handingOver: true });
  return () => {
    entry.locks -= 1;
    update(entry, { handingOver: entry.locks > 0 });
    releaseWhenIdle(key);
  };
}

/**
 * Moves what is written and attached under `from` to `to`, after what `to` already has. Not while something is being
 * uploaded under `from` (`draftHoldOf`): an upload ends under the key it was started with.
 */
export function handOverDraft(from: string, to: string): void {
  const source = entryOf(from);
  const target = entryOf(to);
  whenNotComposing(target, () => {
    const { text, attachments } = source.draft;
    const held = new Set(storedOf(target.draft.attachments).map((item) => item.path));
    const moved = attachments.filter((item) => item.status !== 'stored' || !held.has(item.path));
    for (const item of attachments) if (item.previewUrl !== null && !moved.includes(item)) URL.revokeObjectURL(item.previewUrl);
    moveSentPaths(from, to);
    clearHandOver(from);
    // Not through `setAttachments`: the pictures are the target's now.
    source.unwritten = true;
    update(source, { text: '', attachments: [], revision: nextRevision(), restored: false });
    saveNow(from);
    if (text.trim() !== '') setText(to, target, [target.draft.text, text].filter((part) => part.trim() !== '').join(TEXT_SEPARATOR));
    if (moved.length > 0) setAttachments(to, target, [...target.draft.attachments, ...moved]);
    saveNow(to);
    releaseWhenIdle(from);
    releaseWhenIdle(to);
  });
}

/** For tests: forget every text, as a reload does. */
export function forgetDrafts(): void {
  for (const entry of entries.values()) if (entry.timer !== null) clearTimeout(entry.timer);
  entries.clear();
  unseenFailures.clear();
}

function saveAll(): void {
  for (const key of entries.keys()) {
    saveNow(key);
    // One that could not be written while its inputs were closed has nothing else to let it go.
    releaseWhenIdle(key);
  }
}

// Before a reload or a closed tab; a phone may not send pagehide, so when the page is hidden too.
window.addEventListener('pagehide', saveAll);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveAll(); });
