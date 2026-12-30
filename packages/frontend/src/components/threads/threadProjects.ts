import type { ThreadDetail } from './threadTypes';

/**
 * The projects a thread is at work in, each once: its own, then those of its conversations (the one made last first),
 * then those of its subthreads.
 */
export function threadProjects({ projectId, conversationList, subthreads }: Pick<ThreadDetail, 'projectId' | 'conversationList' | 'subthreads'>): number[] {
  const newestFirst = [...conversationList].sort((a, b) => b.id - a.id);
  const all = [projectId, ...newestFirst.map((c) => c.projectId), ...subthreads.map((sub) => sub.projectId)];
  return [...new Set(all.filter((id): id is number => id !== null))];
}
