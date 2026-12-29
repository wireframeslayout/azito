import { useEffect, useState } from 'react';
import type { Loaded } from '../../hooks/useLoaded';
import { chooseConversation } from './chooseConversation';
import type { ThreadDetail } from './threadTypes';

/**
 * The conversation to show (null: the thread has none to show; undefined: not known yet), written back to the tab.
 * One the tab asks for that the thread does not list may be newer than what was read (a fork, a request to an old tab):
 * another is chosen only once a read made after the asking still does not list it.
 */
export function useShownConversation(
  { data, dataSeq, refresh }: Loaded<ThreadDetail>,
  wanted: number | undefined,
  onChoose: (sessionId: number) => void,
): number | null | undefined {
  const read = data !== null;
  const unlisted = read && wanted !== undefined && !data.conversationList.some((c) => c.id === wanted);
  const [asked, setAsked] = useState<{ sessionId: number; seq: number } | null>(null);
  useEffect(() => {
    // Forgotten once the tab wants another: asking for the same one again is answered by a new read.
    setAsked(unlisted ? { sessionId: wanted, seq: refresh() } : null);
  }, [unlisted, wanted, refresh]);

  const settled = !unlisted || (asked?.sessionId === wanted && dataSeq >= asked.seq);
  const shown = read && settled ? chooseConversation(data, wanted) : undefined;
  useEffect(() => {
    if (shown != null && shown !== wanted) onChoose(shown);
    // The callback is made anew at every render; the choice is what changes.
  }, [shown, wanted]);
  return shown;
}
