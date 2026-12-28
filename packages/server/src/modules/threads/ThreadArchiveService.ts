import type { Principal } from '../../shared/auth/Principal';
import type { KeyedMutex } from '../../shared/keyedMutex';
import { ThreadError, type NewThread, type Thread } from './Thread';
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

function isThreadNotFound(err: unknown): boolean {
  return err instanceof ThreadError && err.code === 'thread_not_found';
}

/** Archives and unarchives a thread with its subthreads: children first on archive, flagged children first on unarchive. */
export class ThreadArchiveService {
  constructor(
    private readonly threads: SqliteThreadRepository,
    private readonly runs: ThreadRunCloser,
    private readonly mutex: KeyedMutex,
  ) {}

  /**
   * Creates a thread; a child is created holding its parent's lock, and refused while the parent is archived so that nothing
   * active can appear under an archived parent.
   */
  async create(input: NewThread): Promise<Thread> {
    const parentId = input.parentId ?? null;
    if (parentId === null) return this.threads.create(input);
    return this.mutex.withLock(String(parentId), async () => {
      const parent = this.threads.find(parentId);
      if (!parent) throw new ThreadError('parent_not_found', `Parent thread ${parentId} does not exist`);
      if (parent.archivedAt !== null) {
        throw new ThreadError('parent_archived', `Parent thread ${parentId} is archived; restore the parent thread first`);
      }
      return this.threads.create(input);
    });
  }

  /**
   * Runs `work` in the lock of the thread's parent (the thread's own lock for a thread without a parent), after refusing a
   * thread whose parent is archived. Archiving and unarchiving a parent use the same lock, so an operation cannot interleave
   * with them.
   */
  async whileActive<T>(threadId: number, work: () => Promise<T> | T): Promise<T> {
    const thread = this.threads.find(threadId);
    if (!thread) return work();
    const key = String(thread.parentId ?? thread.id);
    return this.mutex.withLock(key, async () => {
      const current = this.threads.find(threadId);
      if (!current) return work();
      if (current.parentId !== null) {
        const parent = this.threads.find(current.parentId);
        if (parent && parent.archivedAt !== null) {
          throw new ThreadError('parent_archived', `Parent thread ${parent.id} is archived; restore the parent thread first`);
        }
      }
      return work();
    });
  }

  async archive(id: number, principal: Principal): Promise<void> {
    const key = this.lockKey(id);
    await this.mutex.withLock(key, async () => {
      const thread = this.threads.find(id);
      if (!thread) return;
      if (thread.archivedAt !== null) {
        // A child left active under an archived parent is tidied up when the parent is archived again.
        if (thread.parentId === null) await this.archiveRemainingChildren(thread.id, principal);
        return;
      }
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

    const current = this.threads.find(root.id);
    if (!current || current.archivedAt !== null) return;
    this.threads.setArchivedWithParent(root.id, false);
    await this.runs.close(root.id, principal);
    if (!this.threads.find(root.id)) return;
    this.threads.markArchived(root.id, false);
    await this.archiveRemainingChildren(root.id, principal);
  }

  private async archiveRemainingChildren(rootId: number, principal: Principal): Promise<void> {
    for (;;) {
      if (!this.threads.find(rootId)) return;
      const active = this.threads.list({ parentId: rootId, archived: false });
      if (active.length === 0) return;
      for (const child of active) {
        if (!this.threads.find(child.id)) continue;
        this.runs.assertCloseable(child.id);
      }
      for (const child of active) await this.archiveWithParent(child, principal);
    }
  }

  private async archiveWithParent(child: Thread, principal: Principal): Promise<void> {
    if (!this.threads.find(child.id)) return;
    try {
      this.threads.setArchivedWithParent(child.id, true);
    } catch (err) {
      if (isThreadNotFound(err)) return;
      throw err;
    }
    try {
      await this.runs.close(child.id, principal);
    } catch (err) {
      if (!isThreadNotFound(err)) throw err;
    }
    // A child deleted while it was being archived is skipped.
    if (!this.threads.find(child.id)) return;
    try {
      this.threads.markArchived(child.id, true);
    } catch (err) {
      if (!isThreadNotFound(err)) throw err;
    }
  }

  private async archiveChild(child: Thread, principal: Principal): Promise<void> {
    if (!this.threads.find(child.id)) return;
    try {
      this.runs.assertCloseable(child.id);
    } catch (err) {
      if (isThreadNotFound(err)) return;
      throw err;
    }
    try {
      this.threads.setArchivedWithParent(child.id, false);
    } catch (err) {
      if (isThreadNotFound(err)) return;
      throw err;
    }
    try {
      await this.runs.close(child.id, principal);
    } catch (err) {
      if (!isThreadNotFound(err)) throw err;
    }
    if (!this.threads.find(child.id)) return;
    try {
      this.threads.markArchived(child.id, false);
    } catch (err) {
      if (!isThreadNotFound(err)) throw err;
    }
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
