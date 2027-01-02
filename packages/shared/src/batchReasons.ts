/**
 * The words a batch of sub-threads writes into why an item, or its step, waits. The server's writers are typed with them
 * and the screen words each one, so that a new one is neither written nor shown without the other.
 */

/** Of an item, at the start of its reason. */
export const BATCH_ITEM_REASONS = [
  'insufficient_resources', 'start_refused', 'git_still_running', 'processes_unlisted', 'child_failed', 'child_stopped',
  'child_lost', 'merge_conflict', 'merge_check', 'resume_changed', 'dependency_gone', 'skipped_with', 'no_changes', 'by_hand',
  'carried',
] as const;

/** After `merge_check`: why the merge was not made. */
export const BATCH_MERGE_CHECKS = [
  'would_overwrite', 'identity_missing', 'unsupported_branch_name', 'parent_moved', 'merge_leftovers', 'server_unsupported',
  'worktree_missing', 'sub_worktree_missing', 'branch_changed', 'sub_branch_changed', 'operation_in_progress',
  'sub_operation_in_progress', 'parent_uncommitted', 'sub_not_done', 'sub_uncommitted', 'sub_changed', 'fix_without_merge',
  'fix_blocked_by_untracked',
  'merge_unexpected', 'merge_failed', 'merge_refused', 'merge_timeout', 'merge_left_in_progress', 'abort_failed',
  'carried_missing', 'carried_unreadable',
] as const;

/** After `resume_changed` and `sub_changed`: how the sub-thread's worktree differs from what was shown. */
export const BATCH_SUB_CHANGES = [
  'worktree_gone', 'branch_changed', 'head_changed', 'uncommitted_changed', 'worktree_unreadable',
] as const;

/** Of the step's row. */
export const BATCH_STEP_REASONS = [
  'item_gone', 'owned_by_batch', 'item_run_active', 'batch_interrupted', 'waiting_to_stop', 'nothing_merged',
] as const;

/** Of a `threads` step that is done with every sub-thread skipped: what waits for it is not run. */
export const NOTHING_MERGED = 'nothing_merged' satisfies (typeof BATCH_STEP_REASONS)[number];

export const BATCH_REASON_CODES: readonly string[] = [...new Set<string>([
  ...BATCH_ITEM_REASONS, ...BATCH_MERGE_CHECKS, ...BATCH_SUB_CHANGES, ...BATCH_STEP_REASONS,
])];

type Detailed<Code extends string> = Code | `${Code}: ${string}`;

export type BatchMergeCheck = Detailed<(typeof BATCH_MERGE_CHECKS)[number]>;
export type BatchSubChange = Detailed<(typeof BATCH_SUB_CHANGES)[number]>;
export type BatchStepReason = Detailed<(typeof BATCH_STEP_REASONS)[number]>;
export type BatchItemReason =
  | Detailed<Exclude<(typeof BATCH_ITEM_REASONS)[number], 'merge_check' | 'resume_changed'>>
  | `merge_check: ${BatchMergeCheck}`
  | `resume_changed: ${BatchSubChange}`;
