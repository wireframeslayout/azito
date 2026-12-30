import { createHash } from 'crypto';
import type { IProjectRepository, ProjectRepository } from '../../projects/Project';

/**
 * How the repository and the secrets of a run are told apart, without either being kept: the approval manifest of a Unit
 * run and the snapshot of a workflow run say the same about them.
 */

/**
 * Deterministic digest of a SET of project secret names (Issue #328
 * tenth-round review) — order-independent by construction: callers must
 * pass names already sorted, and this function does not re-sort them itself
 * so a caller mistake is visible rather than silently masked. NUL-delimited
 * between entries, so that no name's suffix can collide with the next name's
 * prefix — secret names are project-admin-authored (not literally
 * attacker-controlled the way a task title is), but the same cheap
 * unambiguous encoding applies regardless.
 */
export function hashSecretNameSet(sortedNames: string[]): string {
  const hash = createHash('sha256');
  for (const name of sortedNames) {
    hash.update(name);
    hash.update('\0');
  }
  return hash.digest('hex');
}

export interface RepositoryIdentity {
  id: number;
  provider: string;
  url: string;
  owner: string | null;
  repoName: string | null;
  tokenDigest: string;
}

export function describeRepository(
  repo: ProjectRepository, projects: Pick<IProjectRepository, 'findRepositoryById'>,
): RepositoryIdentity {
  const token = projects.findRepositoryById(repo.id)?.token;
  const tokenDigest = token ? createHash('sha256').update(token).digest('hex') : 'no_token';
  return { id: repo.id, provider: repo.provider, url: repo.url, owner: repo.owner, repoName: repo.repoName, tokenDigest };
}
