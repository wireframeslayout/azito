import { useEffect } from 'react';
import { useConversationDirectory } from '../../hooks/useConversationDirectory';
import { draftHoldOf, handOverDraft, sessionDraftKey, windowDraftKey } from '../transcript/composerDraftStore';
import { isHandOverMarked } from '../transcript/transcriptDrafts';
import type { ChatSession } from './sessionTypes';

/**
 * Takes in what was written in the chat of a window that is gone now, where a move (or the way back) was asked for and its
 * answer never reached this screen, and this chat was the last one in that window. A window that is still there keeps its
 * own.
 */
export function useStrandedDrafts({ id, leftWindows }: Pick<ChatSession, 'id' | 'leftWindows'>): void {
  const directory = useConversationDirectory();
  const gone = directory?.loaded
    ? leftWindows.filter((number) => !directory.entries.some((entry) => entry.kind === 'terminal' && entry.number === number)).join(',')
    : '';
  useEffect(() => {
    for (const number of gone.split(',').filter(Boolean)) {
      const from = windowDraftKey(Number(number));
      if (!isHandOverMarked(from)) continue;
      const hold = draftHoldOf(from);
      // What is still on its way there is taken the next time.
      if (hold === 'uploading' || hold === 'sending') continue;
      handOverDraft(from, sessionDraftKey(id));
    }
  }, [gone, id]);
}
