import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ChosenOption } from './composerDraftStore';
import type { VisibleInput } from './transcriptTypes';

/** A send refused over text in the agent's input: what was to be sent, where from, and what was seen there. */
export interface BlockedSend {
  value: string;
  option?: ChosenOption;
  /** What the input held then. The offer to send anyway stands only while it still does. */
  draft: string;
  target: string | undefined;
  draftKey: string;
  input: VisibleInput;
  /** The agent's input was not what the person had seen when they chose to send anyway. */
  changed: boolean;
}

interface Current {
  draft: string;
  target: string | undefined;
  draftKey: string;
  readOnly: boolean;
  busy: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

/** The last refused send of one chat input, and whether it is still to be shown. */
export function useBlockedSend({ draft, target, draftKey, readOnly, busy, inputRef }: Current) {
  const [blocked, setBlocked] = useState<BlockedSend | null>(null);
  const focusAfterSendRef = useRef(false);

  // The button can go away with the answer: focus goes back to the input once it can be used again.
  useEffect(() => {
    if (busy || !focusAfterSendRef.current) return;
    focusAfterSendRef.current = false;
    inputRef.current?.focus();
  }, [busy, inputRef]);

  // Compared at every drawing: an attached path or another input changes the text without telling this one.
  const shown = !readOnly && blocked !== null && blocked.draft === draft && blocked.target === target && blocked.draftKey === draftKey
    ? blocked
    : null;

  return { shown, setBlocked, focusAfterSend: () => { focusAfterSendRef.current = true; } };
}
