import type { ThreadConversation, ThreadDetail } from './threadTypes';

/**
 * The conversation a thread's tab shows: the one it remembers, else the thread's main one, else the most recently updated.
 * Only the open ones are picked from, except in an archived thread with none left, which is mostly opened to be read back.
 */
export function chooseConversation(
  { conversationList, mainSessionId, archivedAt }: Pick<ThreadDetail, 'conversationList' | 'mainSessionId' | 'archivedAt'>,
  remembered?: number,
): number | null {
  if (conversationList.some((c) => c.id === remembered)) return remembered!;
  const open = conversationList.filter((c) => c.archivedAt === null);
  const candidates = open.length === 0 && archivedAt !== null ? conversationList : open;
  const main = candidates.find((c) => c.id === mainSessionId);
  if (main) return main.id;
  const newest = candidates.reduce<ThreadConversation | null>((found, c) => (found && found.updatedAt >= c.updatedAt ? found : c), null);
  return newest ? newest.id : null;
}
