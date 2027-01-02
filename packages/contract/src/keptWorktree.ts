import { z } from 'zod';

/** Why a worktree that was to be removed is left where it is. */
const KEPT_WORKTREE_CODES = [
  'not_on_branch', 'uncommitted_changes', 'ignored_files', 'unseen_changes', 'nested_worktree', 'nested_repository',
  'in_use', 'git_refused', 'changes_unreadable', 'index_unreadable', 'server_missing', 'unconfirmed', 'check_failed', 'in_use_elsewhere',
  'own_window_open', 'has_commits', 'has_pull_request', 'conversation_at_work', 'partly_removed', 'moved_aside', 'loose_commits',
] as const;

export type KeptWorktreeCode = (typeof KEPT_WORKTREE_CODES)[number];

export const keptWorktreeSchema = z.object({
  path: z.string(),
  /** In English; a screen says `code` in its own words. */
  reason: z.string(),
  code: z.enum(KEPT_WORKTREE_CODES),
  /** The file, folder or server the code is about, or what git or the host said. */
  detail: z.string().nullable(),
  /** With `own_window_open`: the window to close, to be opened from the screen. */
  window: z.object({ serverName: z.string(), windowId: z.number().int().positive() }).optional(),
});

export type KeptWorktreeView = z.infer<typeof keptWorktreeSchema>;
