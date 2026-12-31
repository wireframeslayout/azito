import { z } from 'zod';

/** Why a worktree that was to be removed is left where it is. */
const KEPT_WORKTREE_CODES = [
  'not_on_branch', 'uncommitted_changes', 'ignored_files', 'unseen_changes', 'nested_worktree', 'nested_repository',
  'in_use', 'git_refused', 'changes_unreadable', 'index_unreadable', 'server_missing', 'unconfirmed', 'check_failed', 'in_use_elsewhere',
] as const;

export type KeptWorktreeCode = (typeof KEPT_WORKTREE_CODES)[number];

export const keptWorktreeSchema = z.object({
  path: z.string(),
  /** In English; a screen says `code` in its own words. */
  reason: z.string(),
  code: z.enum(KEPT_WORKTREE_CODES),
  /** The file, folder or server the code is about, or what git or the host said. */
  detail: z.string().nullable(),
});

export type KeptWorktreeView = z.infer<typeof keptWorktreeSchema>;
