import type { Principal } from '../../shared/auth/Principal';
import type { KeyedMutex } from '../../shared/keyedMutex';
import { ThreadError, type Thread } from './Thread';
import type { SqliteThreadRepository } from './SqliteThreadRepository';

/** What archiving a thread needs from its run: the task side of it, which this module does not import. */
export interface ThreadRunCloser {
  /** Throws when a run of the thread cannot have its window closed here and now; changes nothing. */
  assertCloseable(threadId: number): void;
  /** Stops the run and cleans up its window, worktree and temporary files, then marks the thread archived. */
  close(threadId: number, principal: Principal): Promise<void>;
  /** Marks the latest run open again, without creating a run, window or worktree. */
  reopen(threadId: number): void;
}

/** Archives and unarchives a thread with its subthreads: children first on archive, flagged children first on unarchive. */
export class ThreadArchiveService {
  constructor(
    private readonly threads: SqliteThreadRepository,
    private readonly runs: ThreadRunCloser,
    private readonly mutex: KeyedMutex,
  ) {}

  async archive(id: number, principal: Principal): Promise<void> {
    const key = this.lockKey(id);
    await this.mutex.withLock(key, async () => {
      const thread = this.require(id);
      if (thread.archivedAt !== null) return;
      if (thread.parentId === null) await this.archiveRoot(thread, principal);
      else await this.archiveChild(thread, principal);
    });
  }

  async unarchive(id: number): Promise<void> {
    const key = this.lockKey(id);
    await this.mutex.withLock(key, async () => {
      const thread = this.require(id);
      if (thread.parentId !== null) {
        const parent = this.threads.find(thread.parentId);
        if (parent && parent.archivedAt !== null) {
          throw new ThreadError('parent_archived', `Parent thread ${parent.id} is archived; unarchive it first`);
        }
        this.unarchiveThread(thread);
        return;
      }
      this.unarchiveRoot(thread);
    });
  }

  private lockKey(id: number): string {
    const thread = this.require(id);
    return String(thread.parentId ?? id);
  }

  private require(id: number): Thread {
    const thread = this.threads.find(id);
    if (!thread) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
    return thread;
  }

  private async archiveRoot(root: Thread, principal: Principal): Promise<void> {
    const initial = this.threads.list({ parentId: root.id, archived: false });
    this.runs.assertCloseable(root.id);
    for (const child of initial) this.runs.assertCloseable(child.id);
    for (const child of initial) await this.archiveWithParent(child, principal);
    await this.archiveRemainingChildren(root.id, principal);

    const current = this.require(root.id);
    if (current.archivedAt !== null) return;
    this.threads.setArchivedWithParent(root.id, false);
    await this.runs.close(root.id, principal);
    this.threads.markArchived(root.id, false);
  }

  private async archiveRemainingChildren(rootId: number, principal: Principal): Promise<void> {
    for (;;) {
      const active = this.threads.list({ parentId: rootId, archived: false });
      if (active.length === 0) return;
      for (const child of active) this.runs.assertCloseable(child.id);
      for (const child of active) await this.archiveWithParent(child, principal);
    }
  }

  private async archiveWithParent(child: Thread, principal: Principal): Promise<void> {
    this.threads.setArchivedWithParent(child.id, true);
    await this.runs.close(child.id, principal);
    this.threads.markArchived(child.id, true);
  }

  private async archiveChild(child: Thread, principal: Principal): Promise<void> {
    this.runs.assertCloseable(child.id);
    this.threads.setArchivedWithParent(child.id, false);
    await this.runs.close(child.id, principal);
    this.threads.markArchived(child.id, false);
  }

  private unarchiveRoot(root: Thread): void {
    const children = this.threads.list({ parentId: root.id }).filter((child) => child.archivedWithParent);
    for (const child of children) this.unarchiveThread(child);
    this.unarchiveThread(root);
  }

  private unarchiveThread(thread: Thread): void {
    if (thread.archivedAt !== null) this.runs.reopen(thread.id);
    if (thread.archivedAt !== null || thread.archivedWithParent) this.threads.markUnarchived(thread.id);
  }
}
