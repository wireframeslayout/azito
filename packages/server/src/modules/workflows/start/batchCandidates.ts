import type { BatchCandidate } from '@azito/contract';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import type { Thread } from '../../threads/Thread';
import { itemProblems, type BatchDeps } from './resolveBatch';

export type BatchCandidateDeps = BatchDeps & { threads: Pick<SqliteThreadRepository, 'list'> };

/**
 * The sub-threads of a thread as choices for a batch, oldest first so that they keep their places. Why one cannot be
 * chosen is asked of the same checks as the preview's, without what needs the server: nothing is read from git.
 */
export function batchCandidates(parent: Thread, deps: BatchCandidateDeps): BatchCandidate[] {
  return deps.threads.list({ parentId: parent.id })
    .sort((a, b) => a.id - b.id)
    .map(({ id, title }) => {
      const [found] = itemProblems(parent, id, null, deps);
      return {
        threadId: id,
        title,
        description: deps.tasks.findThreadTask(id)!.description,
        unavailable: found ? { code: found.code, ...(found.detail !== undefined && { detail: found.detail }) } : null,
      };
    });
}
