import type { GitTransport } from './gitPath';
import { getGitConfigValue, setGitConfigValue } from './gitConfigOps';

export type GitIdentity = { name: string; email: string };

export type EnsureGitIdentityResult =
  | { action: 'already_set' }
  | { action: 'applied'; fields: Array<{ key: string; value: string }> }
  | { action: 'hub_missing' };

/** What of the identity git has no value for in the worktree, with the hub's value for it; null when the hub has none to give. */
export async function missingGitIdentity(
  transport: GitTransport,
  worktreePath: string,
  hubIdentity: GitIdentity | null,
): Promise<Array<{ key: string; value: string }> | null> {
  const currentName = await getGitConfigValue(transport, worktreePath, 'user.name');
  const currentEmail = await getGitConfigValue(transport, worktreePath, 'user.email');

  if (currentName && currentEmail) return [];
  if (!hubIdentity) return null;

  return [
    ...(currentName ? [] : [{ key: 'user.name', value: hubIdentity.name }]),
    ...(currentEmail ? [] : [{ key: 'user.email', value: hubIdentity.email }]),
  ];
}

export async function ensureGitIdentity(
  transport: GitTransport,
  worktreePath: string,
  hubIdentity: GitIdentity | null,
): Promise<EnsureGitIdentityResult> {
  const missing = await missingGitIdentity(transport, worktreePath, hubIdentity);
  if (missing === null) return { action: 'hub_missing' };
  if (missing.length === 0) return { action: 'already_set' };

  for (const { key, value } of missing) await setGitConfigValue(transport, worktreePath, key, value);
  return { action: 'applied', fields: missing };
}
