import type { TFunction } from 'i18next';

/** The reasons a run cannot be started that have their own wording (`code` of a problem or of a refusal). */
const WORDED: ReadonlySet<string> = new Set([
  'thread_archived', 'project_required', 'run_active', 'steps_still_running', 'trust_required', 'outside_project', 'folder_unavailable',
  'folder_moved', 'no_project_folder', 'no_base_branch', 'invalid_branch', 'server_required', 'server_not_found', 'isolated_server',
  'server_unsupported', 'not_a_repository', 'worktree_exists', 'branch_in_use', 'branch_exists', 'no_previous_worktree', 'worktree_missing',
  'worktree_other_server', 'branch_changed', 'worktree_unavailable', 'input_policy_deny', 'harness_unsupported', 'extra_args_unsupported',
  'unknown_variables', 'workflow_not_found', 'workflow_broken', 'profile_not_found', 'conversation_profiles', 'skill_not_found',
  'skill_broken', 'skill_unreadable', 'module_not_found', 'too_large', 'target_invalid', 'run_not_found', 'hub_stopping', 'id_reused',
  'insufficient_resources', 'start_withdrawn', 'items_required', 'workflow_not_standalone', 'folder_being_removed',
  'owned_by_batch', 'previous_batch_unsettled', 'items_too_many', 'max_parallel_invalid', 'item_request_empty', 'item_after_cycle',
  'item_after_unknown', 'item_is_self', 'item_not_child', 'item_project_mismatch', 'item_archived', 'item_run_active',
  'item_steps_still_running', 'item_unreadable', 'item_choice_required', 'item_previous_worktree', 'item_choice_invalid',
  'repository_not_registered',
  // Of an automation's settings.
  'workflow_many_targets', 'trigger_not_allowed', 'target_needs_issues', 'input_not_accepted', 'repository_not_found', 'invisible_label',
  'reserved_label', 'public_repository_needs_label', 'repository_unreadable', 'unknown_time_zone', 'repository_unavailable',
]);

/** The fields of an automation's settings: a problem names one in its `detail`, which is not a thing to show. */
export const AUTOMATION_FIELDS: ReadonlySet<string> = new Set([
  'workflow', 'trigger.kind', 'trigger.timeZone', 'target.kind', 'target.repositoryId', 'target.labels', 'baseBranch',
]);

/** What is wrong and how to put it right, or null for a reason this screen has no words for. */
export function problemText(t: TFunction<'workspace'>, code: string | undefined): string | null {
  return code !== undefined && WORDED.has(code) ? t(`workflow.problem.${code}`) : null;
}
