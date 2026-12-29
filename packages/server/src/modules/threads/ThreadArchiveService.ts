import { isOperatorEquivalent, type Principal } from '../../shared/auth/Principal';
import { ThreadError, type NewThread, type Thread } from './Thread';
import type { SqliteThreadRepository } from './SqliteThreadRepository';
import type { ThreadGate } from './ThreadGate';

/** What archiving a thread needs from its run: the task side of it, which this module does not import. */
export interface ThreadRunCloser {
  /** Throws when a run of the thread cannot have its window closed here and now; changes nothing. */
  assertCloseable(threadId: number): void;
  /** Stops the run and cleans up its window, worktree and temporary files, then marks the thread archived. */
  close(threadId: number, principal: Principal): Promise<void>;
  /** Throws when the latest run of the thread cannot be marked open again; changes nothing. */
  assertReopenable(threadId: number): void;
  /** Marks the latest run open again, without creating a run, window or worktree. */
  reopen(threadId: number): void;
}

/** What archiving a thread needs from its conversations. */
export interface ThreadConversationCloser {
  /** Throws `conversations_active` when a conversation of the threads is at work; changes nothing. */
  assertIdle(threadIds: number[]): void;
  /** Stops and archives every open conversation of the thread, until none is left. Rejects with the first that could not be stopped. */
  close(threadId: number): Promise<void>;
  /** The thread is active again: tells the screens about its conversations. */
  reopened(threadId: number): void;
}

export interface ArchiveOptions {
  /** The person was told what conversations are at work and agreed that they are stopped. */
  endConversations: boolean;
}

function isThreadNotFound(err: unknown): boolean {
  return err instanceof ThreadError && err.code === 'thread_not_found';
}

/** Archives and unarchives a thread with its subthreads: children first on archive, flagged children first on unarchive. */
export class ThreadArchiveService {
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
    return this.gate.withKeyLock(String(parentId), async () => {
      const parent = this.threads.find(parentId);
      if (!parent) throw new ThreadError('parent_not_found', `Parent thread ${parentId} does not exist`);
      if (parent.archivedAt !== null) {
        throw new ThreadError('parent_archived', `Parent thread ${parentId} is archived; restore the parent thread first`);
      }
      return this.threads.create(input);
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

  async archive(id: number, principal: Principal, options: ArchiveOptions): Promise<void> {
    await this.gate.withThreadLock(id, async () => {
      const thread = this.threads.find(id);
      if (!thread) return;
      this.assertMayStop(thread, principal, options);
      if (thread.archivedAt !== null) {
        // What was left active under an archived thread is tidied up when it is archived again.
        if (thread.parentId === null) {
          await this.archiveRemainingChildren(thread.id, principal);
          await this.closeArchivedChildren(thread.id);
        }
        await this.closeLeftovers(thread.id, thread.id);
        return;
      }
      if (thread.parentId === null) await this.archiveRoot(thread, principal);
      else await this.archiveChild(thread, principal);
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
        this.assertReopenable([thread]);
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

  private async closeArchivedChildren(rootId: number): Promise<void> {
    for (const child of this.threads.list({ parentId: rootId, archived: true })) await this.closeLeftovers(child.id, rootId);
  }

  /**
   * `askedId`: the thread the person is archiving. One whose run marked it archived before the conversations (its own or a
   * subthread's) could all be stopped says so, not that it is active.
   */
  private async closeLeftovers(threadId: number, askedId: number): Promise<void> {
    try {
      await this.conversations.close(threadId);
    } catch (err) {
      const asked = this.threads.find(askedId);
      if (!asked || asked.archivedAt === null) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new ThreadError('conversations_left', `Thread ${askedId} is archived, but a conversation could not be stopped (${message}). Archive it again to finish.`);
    }
  }

  private async archiveRoot(root: Thread, principal: Principal): Promise<void> {
    const initial = this.threads.list({ parentId: root.id, archived: false });
    this.runs.assertCloseable(root.id);
    for (const child of initial) this.runs.assertCloseable(child.id);
    for (const child of initial) await this.archiveWithParent(child, principal);
    await this.archiveRemainingChildren(root.id, principal);
    await this.closeArchivedChildren(root.id);
    await this.conversations.close(root.id);

    const current = this.threads.find(root.id);
    if (!current || current.archivedAt !== null) return;
    this.threads.setArchivedWithParent(root.id, false);
    await this.runs.close(root.id, principal);
    if (!this.threads.find(root.id)) return;
    await this.closeLeftovers(root.id, root.id);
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
    await this.conversations.close(child.id);
    try {
      await this.runs.close(child.id, principal);
    } catch (err) {
      if (!isThreadNotFound(err)) throw err;
    }
    await this.closeLeftovers(child.id, child.parentId!);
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
    await this.conversations.close(child.id);
    try {
      await this.runs.close(child.id, principal);
    } catch (err) {
      if (!isThreadNotFound(err)) throw err;
    }
    await this.closeLeftovers(child.id, child.id);
    if (!this.threads.find(child.id)) return;
    try {
      this.threads.markArchived(child.id, false);
    } catch (err) {
      if (!isThreadNotFound(err)) throw err;
    }
  }

  private unarchiveRoot(root: Thread): void {
    const children = this.threads.list({ parentId: root.id }).filter((child) => child.archivedWithParent);
    // All of them first: a restore is not left half done.
    this.assertReopenable([...children, root]);
    for (const child of children) this.unarchiveThread(child);
    this.unarchiveThread(root);
  }

  private assertReopenable(threads: Thread[]): void {
    for (const thread of threads) if (thread.archivedAt !== null) this.runs.assertReopenable(thread.id);
  }

  private unarchiveThread(thread: Thread): void {
    if (thread.archivedAt !== null) this.runs.reopen(thread.id);
    if (thread.archivedAt !== null || thread.archivedWithParent) this.threads.markUnarchived(thread.id);
    this.threads.restoreConversations(thread.id);
    this.conversations.reopened(thread.id);
  }
}
