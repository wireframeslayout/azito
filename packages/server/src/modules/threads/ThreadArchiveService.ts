import type { KeptReason } from '../git/keptReason';
import { isOperatorEquivalent, type Principal } from '../../shared/auth/Principal';
import { ThreadError, type NewThread, type Thread } from './Thread';
import type { SqliteThreadRepository } from './SqliteThreadRepository';
import type { ThreadGate } from './ThreadGate';

/** What archiving a thread needs from its run: the task side of it, which this module does not import. */
export interface ThreadRunCloser {
  /** Whether a batch of the thread still holds sub-threads, which has to be stopped before anything waits in the lock. */
  holdsBatch(threadId: number): boolean;
  /**
   * Throws when a run of the thread cannot have its window closed here and now, or its thread is a batch's (other than
   * `stoppingBatch`, the one about to be stopped); changes nothing.
   */
  assertCloseable(threadId: number, stoppingBatch?: number): void;
  /**
   * Stops a workflow run of the thread. Asked before its conversations are closed: a step that saw its conversation end
   * would start the next one.
   */
  stopSteps(threadId: number): Promise<string[]>;
  /**
   * Stops the run and cleans up its window, worktree and temporary files, then marks the thread archived. Resolves with
   * the worktree it left where it is, if it left one.
   */
  close(threadId: number, principal: Principal): Promise<KeptPath | void>;
  /**
   * Marks the latest run open again, without creating a run, window or worktree. A run of the other execution system keeps
   * its state: it is not gone on with, and only the thread's mark comes off.
   */
  reopen(threadId: number): void;
}

/** What archiving a thread needs from its conversations. */
export interface ThreadConversationCloser {
  /** Throws `conversations_active` when a conversation of the threads is at work; changes nothing. */
  assertIdle(threadIds: number[]): void;
  /**
   * Stops and archives every open conversation of the thread, until none is left. Rejects with the first that could not be
   * stopped; without `endConversations`, a CLI that still runs is not ended and refuses with `conversations_active`.
   */
  close(threadId: number, options: ArchiveOptions): Promise<void>;
  /** The thread is active again: tells the screens about its conversations. */
  reopened(threadId: number): void;
}

/** A worktree left where it is, as the answer of an archive lists it. */
export type KeptPath = KeptReason & { path: string };

export type KeptThreadWorktree = KeptPath & { threadId: number };

export interface ArchiveOptions {
  /** The person was told what conversations are at work and agreed that they are stopped. */
  endConversations: boolean;
}

function isThreadNotFound(err: unknown): boolean {
  return err instanceof ThreadError && err.code === 'thread_not_found';
}

/** Archives and unarchives a thread with its subthreads: children first on archive, flagged children first on unarchive. */
export class ThreadArchiveService {
  /** The threads being archived, from the moment it is asked, and how often each. */
  private readonly archiving = new Map<number, number>();

  constructor(
    private readonly threads: SqliteThreadRepository,
    private readonly runs: ThreadRunCloser,
    private readonly conversations: ThreadConversationCloser,
    private readonly gate: ThreadGate,
  ) {}

  /**
   * Creates a thread; a child is created holding its parent's lock, and refused while the parent is archived so that nothing
   * active can appear under an archived parent.
   */
  async create(input: NewThread): Promise<Thread> {
    const parentId = input.parentId ?? null;
    if (parentId === null) return this.threads.create(input);
    return this.underParent(parentId, () => this.threads.create(input));
  }

  /** Runs `work` in one transaction, holding the parent's lock, and only while the parent is active. */
  async underParent<T>(parentId: number, work: () => T): Promise<T> {
    return this.gate.withKeyLock(String(parentId), async () => {
      const parent = this.threads.find(parentId);
      if (!parent) throw new ThreadError('parent_not_found', `Parent thread ${parentId} does not exist`);
      if (parent.archivedAt !== null) {
        throw new ThreadError('parent_archived', `Parent thread ${parentId} is archived; restore the parent thread first`);
      }
      return this.threads.transaction(work);
    });
  }

  hasActiveChildren(threadId: number): boolean {
    return this.gate.hasActiveChildren(threadId);
  }

  hasOpenConversations(threadId: number): boolean {
    return this.threads.hasOpenConversations(threadId);
  }

  /** For a write that may have taken the archived mark off: the conversations that came back with it are told of. */
  conversationsReopened(threadId: number): void {
    this.conversations.reopened(threadId);
  }

  /** Whether it is being archived, which may still be waiting for the thread's lock or be refused. */
  isArchiving(id: number): boolean {
    return this.archiving.has(id);
  }

  /** Resolves with the worktrees it left where they are. */
  async archive(id: number, principal: Principal, options: ArchiveOptions): Promise<KeptThreadWorktree[]> {
    this.archiving.set(id, (this.archiving.get(id) ?? 0) + 1);
    try {
      return await this.gate.withBatchStopped(id, {
        holdsBatch: () => this.runs.holdsBatch(id),
        check: () => {
          const thread = this.threads.find(id);
          if (!thread) return;
          this.assertMayStop(thread, principal, options);
          this.runs.assertCloseable(id);
          // Looked at now: a stopped batch is not brought back when the archive is refused afterwards.
          for (const child of this.threads.list({ parentId: id, archived: false })) this.runs.assertCloseable(child.id, id);
        },
        stop: () => this.stopBatch(id, options),
        work: () => this.archiveLocked(id, principal, options),
      });
    } finally {
      const left = this.archiving.get(id)! - 1;
      if (left === 0) this.archiving.delete(id);
      else this.archiving.set(id, left);
    }
  }

  /**
   * Stops a parent and its batch, outside the lock. A sub-thread's conversation a person has in a terminal keeps its run
   * from being seen to stop; the batch starts nothing more by now, so with the person's agreement to end conversations
   * they are put away first and the stop is asked again.
   */
  private async stopBatch(id: number, options: ArchiveOptions): Promise<string[]> {
    const left = await this.runs.stopSteps(id);
    if (left.length === 0 || !options.endConversations) return left;
    for (const child of this.threads.list({ parentId: id, archived: false })) await this.conversations.close(child.id, options);
    await this.conversations.close(id, options);
    return this.runs.stopSteps(id);
  }

  private async archiveLocked(id: number, principal: Principal, options: ArchiveOptions): Promise<KeptThreadWorktree[]> {
    const kept: KeptThreadWorktree[] = [];
    const thread = this.threads.find(id);
    if (!thread) return kept;
    this.assertMayStop(thread, principal, options);
    if (thread.archivedAt !== null) {
      // What was left active under an archived thread is tidied up when it is archived again.
      if (thread.parentId === null) {
        await this.archiveRemainingChildren(thread.id, principal, options, kept);
        await this.closeArchivedChildren(thread.id, options);
      }
      await this.closeLeftovers(thread.id, thread.id, options);
    } else if (thread.parentId === null) await this.archiveRoot(thread, principal, options, kept);
    else await this.archiveChild(thread, principal, options, kept);
    return kept;
  }

  /**
   * Puts away a thread nothing was done in, only while `isUntouched` holds: it is asked and the mark written in one
   * transaction, so what a person writes meanwhile is never put away. Such a thread has nothing to stop or clean up.
   */
  async archiveIfUntouched(id: number, isUntouched: () => boolean): Promise<boolean> {
    return this.gate.withThreadLock(id, () => {
      // A batch that has taken it in is about to work in it.
      this.runs.assertCloseable(id);
      return this.threads.transaction(() => isUntouched() && this.threads.markArchived(id, false));
    });
  }

  async unarchive(id: number): Promise<void> {
    await this.gate.withThreadLock(id, async () => {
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

  private require(id: number): Thread {
    const thread = this.threads.find(id);
    if (!thread) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
    return thread;
  }

  /** Asked before anything is changed. */
  private assertMayStop(thread: Thread, principal: Principal, options: ArchiveOptions): void {
    const children = thread.parentId === null ? this.threads.list({ parentId: thread.id }) : [];
    const ids = [thread.id, ...children.map((child) => child.id)];
    // Stopping a conversation is the operator's alone, also where archiving a task is not.
    if (!isOperatorEquivalent(principal) && ids.some((id) => this.threads.hasOpenConversations(id))) {
      throw new ThreadError('conversations_require_operator', `Thread ${thread.id} has open conversations: only the operator can archive it`);
    }
    if (!options.endConversations) this.conversations.assertIdle(ids);
  }

  private async closeArchivedChildren(rootId: number, options: ArchiveOptions): Promise<void> {
    for (const child of this.threads.list({ parentId: rootId, archived: true })) await this.closeLeftovers(child.id, rootId, options);
  }

  /**
   * The workflow run is called off first, so that no next step starts; what could not be stopped is asked again once the
   * conversations are put away, which takes back one a person has in a terminal.
   */
  private async closeConversations(threadId: number, options: ArchiveOptions): Promise<void> {
    await this.runs.stopSteps(threadId);
    await this.conversations.close(threadId, options);
    const left = await this.runs.stopSteps(threadId);
    if (left.length > 0) throw new ThreadError('steps_still_running', `Thread ${threadId} has a workflow run that has not stopped: ${left.join('; ')}`);
  }

  private async closeRun(threadId: number, principal: Principal, kept: KeptThreadWorktree[]): Promise<void> {
    const left = await this.runs.close(threadId, principal);
    if (left) kept.push({ threadId, ...left });
  }

  /**
   * `askedId`: the thread the person is archiving. One whose run marked it archived before the conversations (its own or a
   * subthread's) could all be stopped says so, not that it is active.
   */
  private async closeLeftovers(threadId: number, askedId: number, options: ArchiveOptions): Promise<void> {
    try {
      await this.closeConversations(threadId, options);
    } catch (err) {
      const asked = this.threads.find(askedId);
      if (!asked || asked.archivedAt === null) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new ThreadError('conversations_left', `Thread ${askedId} is archived, but a conversation could not be stopped (${message}). Archive it again to finish.`);
    }
  }

  /** A conversation may be added while the last ones are being stopped: it is stopped too, before the thread is marked. */
  private async markWhenClosed(threadId: number, withParent: boolean, askedId: number, options: ArchiveOptions): Promise<void> {
    for (;;) {
      await this.closeLeftovers(threadId, askedId, options);
      // A thread deleted while it was being archived is skipped.
      if (!this.threads.find(threadId)) return;
      try {
        if (this.threads.markArchived(threadId, withParent)) return;
      } catch (err) {
        if (!isThreadNotFound(err)) throw err;
      }
    }
  }

  private async archiveRoot(root: Thread, principal: Principal, options: ArchiveOptions, kept: KeptThreadWorktree[]): Promise<void> {
    const initial = this.threads.list({ parentId: root.id, archived: false });
    this.runs.assertCloseable(root.id);
    for (const child of initial) this.runs.assertCloseable(child.id);
    for (const child of initial) await this.archiveWithParent(child, principal, options, kept);
    await this.archiveRemainingChildren(root.id, principal, options, kept);
    await this.closeArchivedChildren(root.id, options);
    await this.closeConversations(root.id, options);

    const current = this.threads.find(root.id);
    if (!current || current.archivedAt !== null) return;
    this.threads.setArchivedWithParent(root.id, false);
    await this.closeRun(root.id, principal, kept);
    if (!this.threads.find(root.id)) return;
    await this.markWhenClosed(root.id, false, root.id, options);
    await this.archiveRemainingChildren(root.id, principal, options, kept);
  }

  private async archiveRemainingChildren(rootId: number, principal: Principal, options: ArchiveOptions, kept: KeptThreadWorktree[]): Promise<void> {
    for (;;) {
      if (!this.threads.find(rootId)) return;
      const active = this.threads.list({ parentId: rootId, archived: false });
      if (active.length === 0) return;
      for (const child of active) {
        if (!this.threads.find(child.id)) continue;
        this.runs.assertCloseable(child.id);
      }
      for (const child of active) await this.archiveWithParent(child, principal, options, kept);
    }
  }

  private async archiveWithParent(child: Thread, principal: Principal, options: ArchiveOptions, kept: KeptThreadWorktree[]): Promise<void> {
    if (!this.threads.find(child.id)) return;
    try {
      this.threads.setArchivedWithParent(child.id, true);
    } catch (err) {
      if (isThreadNotFound(err)) return;
      throw err;
    }
    await this.closeConversations(child.id, options);
    try {
      await this.closeRun(child.id, principal, kept);
    } catch (err) {
      if (!isThreadNotFound(err)) throw err;
    }
    await this.markWhenClosed(child.id, true, child.parentId!, options);
  }

  private async archiveChild(child: Thread, principal: Principal, options: ArchiveOptions, kept: KeptThreadWorktree[]): Promise<void> {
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
    await this.closeConversations(child.id, options);
    try {
      await this.closeRun(child.id, principal, kept);
    } catch (err) {
      if (!isThreadNotFound(err)) throw err;
    }
    await this.markWhenClosed(child.id, false, child.id, options);
  }

  private unarchiveRoot(root: Thread): void {
    const children = this.threads.list({ parentId: root.id }).filter((child) => child.archivedWithParent);
    for (const child of children) this.unarchiveThread(child);
    this.unarchiveThread(root);
  }

  private unarchiveThread(thread: Thread): void {
    if (thread.archivedAt !== null) this.runs.reopen(thread.id);
    if (thread.archivedAt !== null || thread.archivedWithParent) this.threads.markUnarchived(thread.id);
    this.threads.restoreConversations(thread.id);
    this.conversations.reopened(thread.id);
  }
}
