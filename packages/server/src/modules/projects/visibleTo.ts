import type { Principal } from '../../shared/auth/Principal';
import { sanitizeDiscoveredRemoteUrl } from '../../shared/sanitizeDiscoveredRemoteUrl';

interface WithRepositoryUrls {
  repositoryUrl: string | null;
  repositories: { url: string }[];
}

/**
 * A repository URL is stored as it was typed, and may carry a token that can write to the repository
 * (`https://<PAT>@github.com/...`). A `read` client gets it without the credential, or not at all when it cannot be parsed.
 */
export function visibleTo<T extends WithRepositoryUrls>(principal: Principal | undefined, project: T): T {
  if (principal?.class !== 'client' || principal.scope !== 'read') return project;
  return {
    ...project,
    repositoryUrl: project.repositoryUrl === null ? null : sanitizeDiscoveredRemoteUrl(project.repositoryUrl),
    repositories: project.repositories.map((r) => ({ ...r, url: sanitizeDiscoveredRemoteUrl(r.url) })),
  };
}
