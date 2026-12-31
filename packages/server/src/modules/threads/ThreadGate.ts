import type { KeyedMutex } from '../../shared/keyedMutex';
import { ThreadError, type Thread } from './Thread';
import type { SqliteThreadRepository } from './SqliteThreadRepository';

function lockKeyOf(thread: Thread): string {
  return String(thread.parentId ?? thread.id);
}

/** How many times a lock is taken again when the thread's parent changed while it waited. */
const MAX_LOCK_RETRIES = 5;

type LockOutcome<T> = { rekey: true } | { rekey: false; value: T };

/**
 * Serializes starting a thread's work with archiving it, and refuses a start whose thread (or parent) was archived while
 * it waited. A thread already archived before the wait is let through, so a restore can reach its own work.
 *
 * The lock belongs to the thread's parent (or to the thread itself when it has none). Deleting a parent clears its
 * children's parent_id, so the key a waiting call first used can stop being the thread's key: it re-reads under the lock
 * and takes the current key before running `work` (a bounded number of times).
 */
export class ThreadGate {
  /** Projects being deleted: nothing is started in them. */
  private readonly closing = new Set<number>();
  /**
   * Threads being archived or deleted while their batch is stopped outside the lock: nothing is started in their families.
   * Kept in memory, so that a hub that goes away takes the mark with it.
   */
  private readonly stopping = new Set<number>();

  constructor(
    private readonly threads: SqliteThreadRepository,
    private readonly mutex: KeyedMutex,
  ) {}

  isClosing(threadId: number): boolean {
    return this.stopping.has(threadId);
  }

  /**
   * Runs `work` in the thread's lock, once no batch of the thread holds sub-threads. What stops a batch takes that lock to
   * write, so it cannot be waited for inside: the family is marked in the lock, stopped outside it, and `work` runs in the
   * lock again. A batch that began while the lock was waited for is found in the lock and taken the same way.
   */
  async withBatchStopped<T>(
    threadId: number,
    { holdsBatch, check, stop, work }: { holdsBatch: () => boolean; check: () => void; stop: () => Promise<string[]>; work: () => Promise<T> },
  ): Promise<T> {
    if (!holdsBatch()) {
      const outcome = await this.withThreadLock(threadId, async () => (holdsBatch() ? { held: true as const } : { held: false as const, value: await work() }));
      if (!outcome.held) return outcome.value;
    }
    await this.withThreadLock(threadId, () => {
      if (this.stopping.has(threadId)) throw new ThreadError('thread_closing', `Thread ${threadId} is being archived or deleted`);
      check();
      this.stopping.add(threadId);
    });
    try {
      const left = await stop();
      if (left.length > 0) {
        throw new ThreadError('steps_still_running', `Thread ${threadId} has a workflow run that has not stopped: ${left.join('; ')}`);
      }
      return await this.withThreadLock(threadId, work);
    } finally {
      this.stopping.delete(threadId);
    }
  }

  assertProjectOpen(projectId: number | null): void {
    if (projectId !== null && this.closing.has(projectId)) {
      throw new ThreadError('project_closing', `Project ${projectId} is being deleted`);
    }
  }

  /**
   * Refuses every start in the project from now on, and resolves with the call that opens it again, once what had already
   * begun in the threads `waitsFor` names has let go of their locks.
   */
  async closeProject(projectId: number, waitsFor: (threadId: number) => boolean): Promise<() => void> {
    this.assertProjectOpen(projectId);
    this.closing.add(projectId);
    const reopen = () => { this.closing.delete(projectId); };
    try {
      for (const thread of this.threads.list({ projectId })) {
        if (waitsFor(thread.id)) await this.mutex.withLock(lockKeyOf(thread), async () => undefined);
      }
    } catch (err) {
      reopen();
      throw err;
    }
    return reopen;
  }

  /** Runs `work` in the lock of the thread's parent (the thread's own lock for a thread without a parent). */
  async withActive<T>(threadId: number, work: () => Promise<T> | T): Promise<T> {
    const thread = this.threads.find(threadId);
    if (!thread) return work();
    let key = lockKeyOf(thread);
    for (let attempt = 0; attempt < MAX_LOCK_RETRIES; attempt += 1) {
      const outcome = await this.mutex.withLock(key, async (): Promise<LockOutcome<T>> => {
        const current = this.threads.find(threadId);
        if (!current) return { rekey: false, value: await work() };
        if (lockKeyOf(current) !== key) return { rekey: true };
        // Looked at in the lock: what was waiting for it when the project began to be deleted is refused.
        this.assertProjectOpen(current.projectId);
        if (this.stopping.has(Number(key))) throw new ThreadError('thread_closing', `Thread ${key} is being archived or deleted`);
        if (current.parentId !== null) {
          const parent = this.threads.find(current.parentId);
          if (parent && parent.archivedAt !== null) {
            throw new ThreadError('parent_archived', `Parent thread ${parent.id} is archived; restore the parent thread first`);
          }
        }
        if (thread.archivedAt === null && current.archivedAt !== null) {
          throw new ThreadError('thread_archived', `Thread ${threadId} is archived; restore the thread first`);
        }
        return { rekey: false, value: await work() };
      });
      if (!outcome.rekey) return outcome.value;
      const next = this.threads.find(threadId);
      if (!next) return work();
      key = lockKeyOf(next);
    }
    throw new Error(`Thread ${threadId}: its lock changed every time it was taken (${MAX_LOCK_RETRIES} tries)`);
  }

  /** Runs `work` in the thread's lock without checking whether it is active; a missing thread is `thread_not_found`. */
  async withThreadLock<T>(threadId: number, work: () => Promise<T> | T): Promise<T> {
    const thread = this.require(threadId);
    let key = lockKeyOf(thread);
    for (let attempt = 0; attempt < MAX_LOCK_RETRIES; attempt += 1) {
      const outcome = await this.mutex.withLock(key, async (): Promise<LockOutcome<T>> => {
        const current = this.threads.find(threadId);
        if (current && lockKeyOf(current) !== key) return { rekey: true };
        return { rekey: false, value: await work() };
      });
      if (!outcome.rekey) return outcome.value;
      const next = this.require(threadId);
      key = lockKeyOf(next);
    }
    throw new Error(`Thread ${threadId}: its lock changed every time it was taken (${MAX_LOCK_RETRIES} tries)`);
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
