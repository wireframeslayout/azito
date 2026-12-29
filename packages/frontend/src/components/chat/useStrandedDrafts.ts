import { useEffect } from 'react';
import { useConversationDirectory } from '../../hooks/useConversationDirectory';
import { draftHoldOf, handOverDraft, sessionDraftKey, windowDraftKey } from '../transcript/composerDraftStore';
import type { ChatSession } from './sessionTypes';

/**
 * Takes in what was written in the chat of a window this conversation came from and that is gone now: left there when the
 * answer of the move, or of the way back, never reached this screen. A window that is still there keeps its own.
 */
export function useStrandedDrafts({ id, formerNumbers }: Pick<ChatSession, 'id' | 'formerNumbers'>): void {
  const directory = useConversationDirectory();
  const gone = directory?.loaded
    ? formerNumbers.filter((number) => !directory.entries.some((entry) => entry.kind === 'terminal' && entry.number === number)).join(',')
    : '';
  useEffect(() => {
    for (const number of gone.split(',').filter(Boolean)) {
      const from = windowDraftKey(Number(number));
      const hold = draftHoldOf(from);
      // What is still on its way there is taken the next time.
      if (hold === 'uploading' || hold === 'sending') continue;
      handOverDraft(from, sessionDraftKey(id));
    }
  }, [gone, id]);
}
