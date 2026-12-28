import { useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { appendPaths, insertAtSelection } from '../../lib/windowAttachment';
import { appendToDraft, changeDraft, clearDraft, createDebouncedDraftSaver, loadDraft, saveDraft, subscribeToDraftAppends, subscribeToDraftChanges } from './transcriptDrafts';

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
  /** Replaces the text; the cursor is at its end unless said otherwise. */
  write: (text: string, caret?: number) => void;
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

/** Whether whitespace stands between `before` and `after` where they meet. */
const isApart = (before: string, after: string): boolean => /\s$/.test(before) || /^\s/.test(after);

/** What is left once `sent` has been taken: `rest` in its place, and whatever was written before or after it. */
function withoutSent(current: string, sent: string, rest: string): string {
  if (current === sent) return rest;
  const after = current.slice(sent.length);
  if (current.startsWith(sent) && isApart(sent, after)) return rest ? `${rest}${after}` : after.trimStart();
  const before = current.slice(0, -sent.length);
  if (current.endsWith(sent) && isApart(before, sent)) return rest ? `${before}${rest}` : before.trimEnd();
  // The sent text itself was changed: it cannot be told apart from what is new.
  return current;
}

export function useComposerDraft(key: string): ComposerDraft {
  // The backup is read once, when the owner appears (and when it is given another conversation).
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
  const inputRef = useRef<HTMLTextAreaElement>(null);
  /** What this owner last read from or wrote to each backup: only that may be removed by it. */
  const knownRef = useRef(new Map([[key, initial]]));
  const [saver] = useState(() => createDebouncedDraftSaver(DRAFT_SAVE_DEBOUNCE_MS, (savedKey, text) => {
    if (text === knownRef.current.get(savedKey)) return;
    if (text !== '') saveDraft(savedKey, text);
    else if (loadDraft(savedKey) === knownRef.current.get(savedKey)) clearDraft(savedKey);
    knownRef.current.set(savedKey, text);
  }));

  // Another conversation: its backup takes the input before anything is written under its key.
  if (draft.key !== key) {
    const stored = loadDraft(key);
    knownRef.current.set(key, stored);
    textRef.current = stored;
    keyRef.current = key;
    setDraft({ key, text: stored, caret: stored.length });
    setRestored(stored !== '');
    setError(null);
  }

  const write = (text: string, caret = text.length) => {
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
      appendToDraft(key, [path]);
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
    const inserted = insertAtSelection(textRef.current, el.selectionStart, el.selectionEnd, path);
    // At once: the path of the next file must not be put into the text from before this one.
    flushSync(() => write(inserted.text, inserted.caret));
    el.focus();
    el.setSelectionRange(inserted.caret, inserted.caret);
  };

  const beginSend = (rest: string) => {
    const sent = textRef.current;
    sendingRef.current = true;
    setInFlight(true);
    setError(null);
    return (refusal: string | null) => {
      sendingRef.current = false;
      setInFlight(false);
      const queued = queuedPathsRef.current.splice(0);
      if (refusal === null) {
        const take = (current: string) => withoutSent(current, sent, rest);
        if (holds(key)) change(take);
        else changeDraft(key, take);
      } else if (holds(key)) {
        setError(refusal);
      }
      // The paths that ended during the send follow what is left.
      for (const { key: startedKey, path } of queued) {
        if (holds(startedKey)) change((current) => appendPaths(current, [path]));
        else appendToDraft(startedKey, [path]);
      }
      saver.flush();
    };
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Leaving, or another conversation: what waits for the pause in typing is written now.
  useEffect(() => () => saver.flush(), [key, saver]);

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

  // Uploads and failed sends whose own owner is gone reach the input that is here now.
  useEffect(() => subscribeToDraftAppends(key, (paths) => {
    if (sendingRef.current) {
      for (const path of paths) queuedPathsRef.current.push({ key, path });
      return;
    }
    change((current) => appendPaths(current, paths));
  }), [key]);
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
