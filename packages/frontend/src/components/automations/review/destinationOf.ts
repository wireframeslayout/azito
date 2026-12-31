import { AUTOMATION_FIELDS } from '../../threads/workflow/problemText';

/** Where a problem is put right: the automation's own form, the project's screen or the settings. */
export type Destination = 'form' | 'servers' | 'repositories' | 'profiles' | 'skills';

const BY_CODE: Record<string, Destination> = {
  repository_not_found: 'repositories', not_a_repository: 'servers', repository_unavailable: 'servers', no_project_folder: 'servers',
  folder_unavailable: 'servers', folder_moved: 'servers', server_required: 'servers', server_not_found: 'servers',
  isolated_server: 'servers', server_unsupported: 'servers', no_base_branch: 'servers', input_policy_deny: 'servers',
  profile_not_found: 'profiles', conversation_profiles: 'profiles', harness_unsupported: 'profiles', extra_args_unsupported: 'profiles',
  skill_not_found: 'skills', skill_broken: 'skills', skill_unreadable: 'skills', module_not_found: 'skills', unknown_variables: 'skills',
  too_large: 'skills', workflow_broken: 'form', workflow_not_found: 'form', invalid_branch: 'form',
};

export function destinationOf({ code, detail }: { code: string; detail?: string }): Destination | null {
  // A problem of the settings names the field it is of.
  if (detail !== undefined && AUTOMATION_FIELDS.has(detail)) return code === 'repository_not_found' ? 'repositories' : 'form';
  return BY_CODE[code] ?? null;
}
