import type { TFunction } from 'i18next';

/** The reasons a run cannot be started that have their own wording (`code` of a problem or of a refusal). */
const WORDED: ReadonlySet<string> = new Set([
  'thread_archived', 'project_required', 'run_active', 'steps_still_running', 'trust_required', 'outside_project', 'folder_unavailable',
  'folder_moved', 'no_project_folder', 'no_base_branch', 'invalid_branch', 'server_required', 'server_not_found', 'isolated_server',
  'server_unsupported', 'not_a_repository', 'worktree_exists', 'branch_in_use', 'branch_exists', 'no_previous_worktree', 'worktree_missing',
  'worktree_other_server', 'branch_changed', 'worktree_unavailable', 'input_policy_deny', 'harness_unsupported', 'extra_args_unsupported',
  'unknown_variables', 'workflow_not_found', 'workflow_broken', 'profile_not_found', 'conversation_profiles', 'skill_not_found',
  'skill_broken', 'skill_unreadable', 'module_not_found', 'too_large', 'target_invalid', 'run_not_found', 'hub_stopping', 'id_reused',
  'insufficient_resources', 'start_withdrawn', 'batch_not_available', 'items_required', 'workflow_not_standalone',
]);

/** What is wrong and how to put it right, or null for a reason this screen has no words for. */
export function problemText(t: TFunction<'workspace'>, code: string | undefined): string | null {
  return code !== undefined && WORDED.has(code) ? t(`workflow.problem.${code}`) : null;
}
