import type { TFunction } from 'i18next';

/** The refusals of the automation routes that have words here. */
const WORDED = [
  'workflow_not_standalone', 'workflow_many_targets', 'trigger_not_allowed', 'target_needs_issues', 'input_not_accepted',
  'unknown_time_zone', 'invalid_branch', 'workflow_broken', 'workflow_not_found', 'repository_not_found', 'invisible_label',
  'reserved_label', 'repository_unreadable', 'public_repository_needs_label', 'author_not_chosen', 'author_not_found',
  'author_unreadable', 'project_not_found', 'thread_archived', 'rev_conflict', 'automation_not_found', 'automation_busy', 'hub_stopping',
  'steps_still_running', 'too_many_issues', 'issues_unreadable', 'approval_too_large', 'turned_off_meanwhile', 'invalid_automation',
  // Of trying once, running again and calling off.
  'issue_has_open_fire', 'issue_not_found', 'not_an_issue', 'issue_unreadable', 'input_too_large', 'repository_moved', 'repository_changed',
  'worktree_cleanup_running', 'workflow_changed', 'id_reused', 'fire_not_found', 'fire_not_ended', 'fire_has_no_issue', 'target_not_issues',
] as const;

/** The refusal in the person's own language; what the hub said only where there are no words for its code. */
export function refusalText(t: TFunction<'automations'>, code: string | undefined, said: string, value = ''): string {
  const worded = WORDED.find((known) => known === code);
  return worded ? t(`code.${worded}`, { value }) : said;
}
