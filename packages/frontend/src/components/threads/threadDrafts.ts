import { loadDraftChoices, saveDraftChoices } from '../chat/draftChoices';
import { isDraftInUse } from '../chat/draftSend';
import { loadNewRequest, saveNewRequest } from '../chat/newRequest';
import { loadDraft, saveDraft } from '../transcript/transcriptDrafts';
import type { ThreadDetail } from './threadTypes';

/** The draft of the form a thread with no conversation shows. */
export const firstDraftKey = (threadId: number): string => `new-thread-${threadId}`;
/** The draft of the form a side chat is started from. */
export const subchatDraftKey = (threadId: number): string => `subchat-${threadId}`;

/**
 * The first form is not shown again once the thread has a conversation: what was left in it is taken into the side chat's
 * form, unless that has a text of its own.
 */
export function adoptFirstDraft({ id, conversationList }: Pick<ThreadDetail, 'id' | 'conversationList'>): void {
  const from = firstDraftKey(id);
  const to = subchatDraftKey(id);
  const text = loadDraft(from);
  if (conversationList.length === 0 || text === '' || loadDraft(to) !== '' || isDraftInUse(from) || !saveDraft(to, text)) return;
  saveNewRequest(to, loadNewRequest(from));
  saveDraftChoices(to, loadDraftChoices(from));
  saveDraft(from, '');
  saveNewRequest(from, null);
  saveDraftChoices(from, null);
}
