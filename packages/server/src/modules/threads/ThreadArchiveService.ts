import type { Principal } from '../../shared/auth/Principal';

/** What archiving a thread needs from its run: the task side of it, which this module does not import. */
export interface ThreadRunCloser {
  /** Throws when a run of the thread cannot have its window closed here and now; changes nothing. */
  assertCloseable(threadId: number): void;
  /** Stops the run and cleans up its window, worktree and temporary files, then marks the thread archived. */
  close(threadId: number, principal: Principal): Promise<void>;
  /** Marks the latest run open again, without creating a run, window or worktree. */
  reopen(threadId: number): void;
}
