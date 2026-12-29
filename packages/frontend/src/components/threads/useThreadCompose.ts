import { useEffect, useRef, useState } from 'react';
import type { ThreadDetail } from './threadTypes';

export interface ThreadCompose {
  /** The form for a new conversation is there. It stays until the conversation is made or the person closes it. */
  open: boolean;
  /** It is in front of the conversations. */
  front: boolean;
  show: () => void;
  /** Behind the conversations, with what was written and chosen kept. */
  hide: () => void;
  close: () => void;
  ref: React.RefObject<HTMLDivElement | null>;
}

/** `wanted`: the conversation the thread's tab is asked to show. */
export function useThreadCompose(data: ThreadDetail | null, wanted: number | undefined, readOnly: boolean): ThreadCompose {
  const [state, setState] = useState<'closed' | 'front' | 'back'>('closed');
  const [lastWanted, setLastWanted] = useState(wanted);
  const ref = useRef<HTMLDivElement>(null);
  const archived = !!data && data.archivedAt !== null;
  // A thread with no conversation shows the form from the start. One just made is asked for before it is listed.
  if (data && data.conversationList.length === 0 && !archived && !readOnly && wanted === undefined && state !== 'front') setState('front');
  // Another conversation was asked for from outside (search, a notification).
  if (wanted !== lastWanted) {
    setLastWanted(wanted);
    if (lastWanted !== undefined && wanted !== undefined && state === 'front') setState('back');
  }
  const front = state === 'front' && !archived;
  useEffect(() => {
    if (front) ref.current?.querySelector<HTMLElement>('textarea, select')?.focus();
  }, [front]);
  return {
    open: state !== 'closed' && !readOnly,
    front,
    show: () => setState('front'),
    hide: () => setState((now) => (now === 'front' ? 'back' : now)),
    close: () => setState('closed'),
    ref,
  };
}
