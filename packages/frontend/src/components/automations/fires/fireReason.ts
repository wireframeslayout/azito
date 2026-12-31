import type { TFunction } from 'i18next';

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
  'check_failed', 'start_failed', 'resources_timeout', 'run_gone', 'stopped_by_user', 'stopped_by_hub',
] as const;

/** The reason in the person's own language; a code there are no words for is shown as it is. */
export function fireReason(t: TFunction<'automations'>, reason: string | null): string | null {
  if (reason === null) return null;
  const known = REASONS.find((code) => code === reason);
  return known ? t(`fires.reason.${known}`) : t('fires.reason.unknown', { code: reason });
}
