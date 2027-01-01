import type { TFunction } from 'i18next';
import { problemText } from '../../threads/workflow/problemText';

/** The codes the hub writes for why a fire waits, was passed over or ended. */
export const REASONS = [
  // Why a person is asked.
  'edited_by_other', 'moved', 'written_by_app', 'imported', 'history_unreadable', 'history_unknown', 'text_differs', 'body_changed', 'approval_required',
  // Why it waits to start.
  'insufficient_resources', 'busy', 'trial_running', 'issue_unreadable',
  // Why it was passed over or called off.
  'hub_was_stopped', 'superseded', 'waiting_for_person', 'input_too_large', 'settings_changed', 'declined', 'no_target',
  'cancelled_by_user', 'automation_off', 'thread_archived', 'issue_closed', 'label_removed', 'issue_gone', 'repository_moved',
  // Why it failed or was stopped.
  'check_failed', 'start_failed', 'resources_timeout', 'run_gone', 'stopped_by_user', 'stopped_by_hub', 'unexpected_error',
  // Refusals of a start that the screen of a run has no words for.
  'approval_conflict', 'author_not_chosen', 'author_not_found', 'author_unreadable', 'batch_called_off', 'conversations_left',
  'conversations_require_operator', 'fire_called_off', 'fire_waits', 'invalid_snapshot', 'item_is_self', 'item_not_child',
  'item_project_mismatch', 'item_unreadable', 'owned_by_batch', 'parent_archived', 'parent_not_found', 'previous_batch_unsettled',
  'project_closing', 'project_folder_changed', 'project_mismatch', 'project_not_found', 'request_required', 'session_not_found',
  'session_not_in_thread', 'step_session_not_openable', 'thread_closing', 'thread_not_found', 'too_deep', 'workflow_changed',
  'workspace_required', 'worktree_changed',
] as const;

/**
 * The reason in the person's own language: the fires' own words, or those the screen of a run says a problem in. A code
 * there are no words for is shown as it is.
 */
export function fireReason(t: TFunction<'automations'>, workspace: TFunction<'workspace'>, reason: string | null): string | null {
  if (reason === null) return null;
  const known = REASONS.find((code) => code === reason);
  return known ? t(`fires.reason.${known}`) : problemText(workspace, reason) ?? t('fires.reason.unknown', { code: reason });
}
