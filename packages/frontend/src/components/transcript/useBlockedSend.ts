import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ChosenOption } from './composerDraftStore';
import type { VisibleInput } from './transcriptTypes';

/** A send refused over text in the agent's input: what was to be sent, where from, and what was seen there. */
export interface BlockedSend {
  value: string;
  option?: ChosenOption;
  /** What the input held then, and the draft's `revision`. The offer to send anyway stands only while both are the same. */
  draft: string;
  revision: number;
  target: string | undefined;
  draftKey: string;
  input: VisibleInput;
  /** The agent's input was not what the person had seen when they chose to send anyway. */
  changed: boolean;
}

interface Current {
  draft: string;
  revision: number;
  target: string | undefined;
  draftKey: string;
  readOnly: boolean;
  busy: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

/** The last refused send of one chat input, and whether it is still to be shown. */
export function useBlockedSend({ draft, revision, target, draftKey, readOnly, busy, inputRef }: Current) {
  const [blocked, setBlocked] = useState<BlockedSend | null>(null);
  const focusAfterSendRef = useRef(false);

  // The button can go away with the answer: focus goes back to the input once it can be used again.
  useEffect(() => {
    if (busy || !focusAfterSendRef.current) return;
    focusAfterSendRef.current = false;
    inputRef.current?.focus();
  }, [busy, inputRef]);

  // Compared at every drawing: an attached path or another input changes the draft without telling this one.
  const isCurrent = blocked !== null && blocked.revision === revision && blocked.draft === draft
    && blocked.target === target && blocked.draftKey === draftKey;
  // Dropped for good while drawing: coming back to how it was does not bring the offer back.
  if (blocked !== null && !isCurrent) setBlocked(null);
  const shown = isCurrent && !readOnly ? blocked : null;

  return { shown, setBlocked, focusAfterSend: () => { focusAfterSendRef.current = true; } };
}
