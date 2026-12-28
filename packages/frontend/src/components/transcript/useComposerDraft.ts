import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { appendPaths, insertAtSelection } from '../../lib/windowAttachment';
import { clearDraft, createDebouncedDraftSaver, loadDraft, saveDraft, subscribeToDraftChanges } from './transcriptDrafts';
import { deliverPaths, finishSend, joinDrafts, leaveDrafts, noteBackup, startSend, type DraftHolder, type Send } from './draftHolders';
import { followSpan, withoutSpan, type Span } from './sentSpan';

const DRAFT_SAVE_DEBOUNCE_MS = 300;

/**
 * The text of a chat's input, owned by the view around the input: the input may be drawn anew (another conversation, a
 * subagent view) and the text, its uploads and its send stay with the owner.
 */
export interface ComposerDraft {
  /** The backup in localStorage this text is kept under. */
  key: string;
  text: string;
  caret: number;
  setCaret: (caret: number) => void;
  /**
   * Replaces the text; the cursor is at its end unless said otherwise. `replaced` is what was selected when the edit was
   * made: without it, typing over the whole sent text cannot be told from writing after it.
   */
  write: (text: string, caret?: number, replaced?: Span) => void;
  /** Writes the backup now instead of after the pause in typing. */
  save: () => void;
  /** The input that is drawn now: where an attached path is put. */
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** Puts the path of a stored attachment into this text, or into its backup when the owner is gone. */
  insertPath: (path: string) => void;
  /** A send of this owner has no answer yet. */
  inFlight: boolean;
  /**
   * Starts a send of what is written now; call the result with the refusal, or null when it was taken. A taken send
   * leaves `rest` where the sent text was, and keeps what was added meanwhile.
   */
  beginSend: (rest: string) => (refusal: string | null) => void;
  sendError: string | null;
  /** Says why a send failed, unless the text has gone to another conversation or the owner is gone. */
  setSendError: (error: string | null) => void;
  /** The text came from the backup and that has not been pointed out long enough yet. */
  restored: boolean;
  dismissRestored: () => void;
}

export function useComposerDraft(key: string): ComposerDraft {
  // The backup is read when the owner appears (and when it is given another conversation).
  const [initial] = useState(() => loadDraft(key));
  const [draft, setDraft] = useState({ key, text: initial, caret: 0 });
  const [restored, setRestored] = useState(initial !== '');
  const [inFlight, setInFlight] = useState(false);
  const [sendError, setError] = useState<string | null>(null);
  const textRef = useRef(initial);
  const keyRef = useRef(key);
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);
  const queuedPathsRef = useRef<{ key: string; path: string }[]>([]);
  const editedRef = useRef(false);
  const holderRef = useRef<DraftHolder | null>(null);
  /** This owner's uploads: an input that takes its text over gets the ones that end after it is gone. */
  const [line] = useState(() => ({}));
  const inputRef = useRef<HTMLTextAreaElement>(null);
  /** What this owner last read from or wrote to each backup: only that may be removed by it. */
  const knownRef = useRef(new Map([[key, initial]]));
  const [saver] = useState(() => createDebouncedDraftSaver(DRAFT_SAVE_DEBOUNCE_MS, (savedKey, text) => {
    if (text === knownRef.current.get(savedKey)) return;
    // Another input's backup is not removed by this one being empty.
    const removesOthers = text === '' && loadDraft(savedKey) !== knownRef.current.get(savedKey);
    if (!removesOthers) {
      // A backup that could not be written stays known by what it still holds, so that it can be removed later.
      if (!(text === '' ? clearDraft(savedKey) : saveDraft(savedKey, text))) return;
      noteBackup(savedKey, text, holderRef.current?.marks ?? new Map());
    }
    knownRef.current.set(savedKey, text);
  }));

  // Another conversation: its backup takes the input before anything is written under its key.
  if (draft.key !== key) {
    const stored = loadDraft(key);
    knownRef.current.set(key, stored);
    editedRef.current = false;
    textRef.current = stored;
    keyRef.current = key;
    setDraft({ key, text: stored, caret: stored.length });
    setRestored(stored !== '');
    setError(null);
  }

  const write = (text: string, caret = text.length, replaced?: Span) => {
    const marks = holderRef.current?.marks;
    for (const [send, span] of marks ?? []) {
      const followed = followSpan(span, textRef.current, text, replaced);
      if (followed) marks?.set(send, followed);
      else marks?.delete(send);
    }
    editedRef.current = true;
    textRef.current = text;
    setDraft({ key: keyRef.current, text, caret });
    saver.schedule(keyRef.current, text);
  };
  const change = (next: (current: string) => string) => {
    const text = next(textRef.current);
    // A change that changes nothing is not an edit: a backup that was only read is never written back.
    if (text !== textRef.current) write(text);
  };
  /** False once the owner is gone or has moved to another conversation than `startedKey`. */
  const holds = (startedKey: string) => mountedRef.current && keyRef.current === startedKey;

  const insertPath = (path: string) => {
    if (!holds(key)) {
      deliverPaths(key, line, [path]);
      return;
    }
    if (sendingRef.current) {
      queuedPathsRef.current.push({ key, path });
      return;
    }
    const el = inputRef.current;
    if (!el) {
      change((current) => appendPaths(current, [path]));
      return;
    }
    const selected = { start: el.selectionStart, end: el.selectionEnd };
    const inserted = insertAtSelection(textRef.current, selected.start, selected.end, path);
    // At once: the path of the next file must not be put into the text from before this one.
    flushSync(() => write(inserted.text, inserted.caret, selected));
    el.focus();
    el.setSelectionRange(inserted.caret, inserted.caret);
  };

  const beginSend = (rest: string) => {
    const send: Send = { sent: textRef.current, rest };
    saver.flush();
    if (holderRef.current) startSend(key, holderRef.current, send);
    sendingRef.current = true;
    setInFlight(true);
    setError(null);
    return (refusal: string | null) => {
      sendingRef.current = false;
      setInFlight(false);
      finishSend(key, send, refusal === null);
      if (refusal !== null && holds(key)) setError(refusal);
      // The paths that ended during the send follow what is left.
      for (const { key: startedKey, path } of queuedPathsRef.current.splice(0)) {
        if (holds(startedKey)) change((current) => appendPaths(current, [path]));
        else deliverPaths(startedKey, line, [path]);
      }
      saver.flush();
    };
  };

  // After the cleanup of an owner drawn away in the same render, which writes what it had not written yet: what is read
  // here includes it, and what is written here on the way out is there for the next one.
  useLayoutEffect(() => {
    mountedRef.current = true;
    const stored = loadDraft(key);
    if (!editedRef.current && stored !== textRef.current) {
      knownRef.current.set(key, stored);
      textRef.current = stored;
      setDraft({ key, text: stored, caret: stored.length });
      setRestored(stored !== '');
    }
    const holder: DraftHolder = {
      lines: new Set([line]),
      marks: new Map(),
      // What this owner last had under `key`: by the time it leaves, it may hold another conversation's text.
      text: () => (keyRef.current === key ? textRef.current : knownRef.current.get(key)!),
      isUntouched: () => !editedRef.current,
      takeSent: (send) => {
        const span = holder.marks.get(send)!;
        holder.marks.delete(send);
        change((current) => withoutSpan(current, span, send.rest));
        saver.flush();
      },
      addPaths: (paths) => {
        if (sendingRef.current) queuedPathsRef.current.push(...paths.map((path) => ({ key, path })));
        else change((current) => appendPaths(current, paths));
      },
    };
    holderRef.current = holder;
    joinDrafts(key, holder);
    return () => {
      saver.flush();
      mountedRef.current = false;
      leaveDrafts(key, holder);
    };
  }, [key, line, saver]);

  // Also before a reload or a closed tab; a phone may not send pagehide, so when the page is hidden too.
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === 'hidden') saver.flush(); };
    window.addEventListener('pagehide', saver.flush);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('pagehide', saver.flush);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [saver]);

  // A failed send of a headless chat whose input is gone comes back to the input that is here now.
  useEffect(() => subscribeToDraftChanges(key, change), [key]);

  return {
    key,
    text: draft.text,
    caret: draft.caret,
    setCaret: (caret) => setDraft((current) => ({ ...current, caret })),
    write,
    save: saver.flush,
    inputRef,
    insertPath,
    inFlight,
    beginSend,
    sendError,
    setSendError: (error) => { if (holds(key)) setError(error); },
    restored,
    dismissRestored: () => setRestored(false),
  };
}
