import type { KeyedMutex } from '../../shared/keyedMutex';
import { ThreadError, type Thread } from './Thread';
import type { SqliteThreadRepository } from './SqliteThreadRepository';

function lockKeyOf(thread: Thread): string {
  return String(thread.parentId ?? thread.id);
}

/**
 * Serializes starting a thread's work with archiving it, and refuses a start whose thread (or parent) was archived while
 * it waited. A thread already archived before the wait is let through, so a restore can reach its own work.
 */
export class ThreadGate {
  constructor(
    private readonly threads: SqliteThreadRepository,
    private readonly mutex: KeyedMutex,
  ) {}

  /** Runs `work` in the lock of the thread's parent (the thread's own lock for a thread without a parent). */
  async withActive<T>(threadId: number, work: () => Promise<T> | T): Promise<T> {
    const thread = this.threads.find(threadId);
    if (!thread) return work();
    return this.withKeyLock(lockKeyOf(thread), async () => {
      const current = this.threads.find(threadId);
      if (!current) return work();
      if (current.parentId !== null) {
        const parent = this.threads.find(current.parentId);
        if (parent && parent.archivedAt !== null) {
          throw new ThreadError('parent_archived', `Parent thread ${parent.id} is archived; restore the parent thread first`);
        }
      }
      if (thread.archivedAt === null && current.archivedAt !== null) {
        throw new ThreadError('thread_archived', `Thread ${threadId} is archived; restore the thread first`);
      }
      return work();
    });
  }

  /** Runs `work` in the thread's lock without checking whether it is active; a missing thread is `thread_not_found`. */
  async withThreadLock<T>(threadId: number, work: () => Promise<T> | T): Promise<T> {
    const thread = this.require(threadId);
    return this.withKeyLock(lockKeyOf(thread), work);
  }

  /** Runs `work` in the lock named `key` (a parent thread's id when creating a child). */
  async withKeyLock<T>(key: string, work: () => Promise<T> | T): Promise<T> {
    return this.mutex.withLock(key, async () => work());
  }

  hasActiveChildren(threadId: number): boolean {
    return this.threads.list({ parentId: threadId, archived: false }).length > 0;
  }

  private require(id: number): Thread {
    const thread = this.threads.find(id);
    if (!thread) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
    return thread;
  }
}
