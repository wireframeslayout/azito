import { useEffect, useState } from 'react';
import type { Loaded } from '../../hooks/useLoaded';
import { chooseConversation } from './chooseConversation';
import type { ThreadDetail } from './threadTypes';

/**
 * The conversation to show (null: there is none to show; undefined: not known yet), written back to the tab: with none,
 * the tab lets go of the one it asked for, which would otherwise count as watched.
 * One the tab asks for that the thread does not list may be newer than what was read (a fork, a request to an old tab):
 * another is chosen only once a read made after the asking still does not list it.
 */
export function useShownConversation(
  { data, dataSeq, error, refresh }: Loaded<ThreadDetail>,
  wanted: number | undefined,
  onChoose: (sessionId: number | undefined) => void,
): number | null | undefined {
  const read = data !== null;
  const unlisted = read && wanted !== undefined && !data.conversationList.some((c) => c.id === wanted);
  const [asked, setAsked] = useState<{ sessionId: number; seq: number } | null>(null);
  useEffect(() => {
    // Forgotten once the tab wants another: asking for the same one again is answered by a new read.
    setAsked(unlisted ? { sessionId: wanted, seq: refresh() } : null);
  }, [unlisted, wanted, refresh]);

  const settled = !unlisted || (asked?.sessionId === wanted && dataSeq >= asked.seq);
  const gone = error?.code === 'thread_not_found';
  const shown = gone ? null : read && settled ? chooseConversation(data, wanted) : undefined;
  useEffect(() => {
    if (shown !== undefined && (shown ?? undefined) !== wanted) onChoose(shown ?? undefined);
    // The callback is made anew at every render; the choice is what changes.
  }, [shown, wanted]);
  return shown;
}
