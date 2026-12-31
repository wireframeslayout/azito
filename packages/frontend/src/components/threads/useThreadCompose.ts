import { useEffect, useRef, useState } from 'react';
import type { ThreadDetail } from './threadTypes';

export interface ThreadCompose {
  /**
   * The form for a new conversation is in front of the conversations: from the start in a thread with none, until it is
   * closed or a conversation is chosen. What is written in it is kept as a draft.
   */
  front: boolean;
  close: () => void;
  ref: React.RefObject<HTMLDivElement | null>;
}

/**
 * `wanted`: the conversation the thread's tab is asked to show. `hasAutomation`: a thread with an automation is not made
 * to talk in, so it opens no form by itself; `undefined` while that is not known.
 */
export function useThreadCompose(data: ThreadDetail | null, wanted: number | undefined, readOnly: boolean, hasAutomation: boolean | undefined): ThreadCompose {
  const [open, setOpen] = useState(false);
  const [lastWanted, setLastWanted] = useState(wanted);
  const ref = useRef<HTMLDivElement>(null);
  const writable = !!data && data.archivedAt === null && !readOnly;
  // A thread with no conversation shows the form from the start. One just made is asked for before it is listed.
  if (writable && hasAutomation === false && data.conversationList.length === 0 && wanted === undefined && !open) setOpen(true);
  // Another conversation was asked for from outside (search, a notification).
  if (wanted !== lastWanted) {
    setLastWanted(wanted);
    if (lastWanted !== undefined && wanted !== undefined) setOpen(false);
  }
  const front = open && writable;
  useEffect(() => {
    if (front) ref.current?.querySelector<HTMLElement>('textarea, select')?.focus();
  }, [front]);
  return { front, close: () => setOpen(false), ref };
}
