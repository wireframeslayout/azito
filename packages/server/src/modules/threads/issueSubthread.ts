import { parseRemoteUrl } from '../git/parseRemoteUrl';
import type { IProjectRepository, ProjectRepository } from '../projects/Project';
import type { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';
import { issueReferenceOf, issueRepositoryOf } from './references/referenceTarget';
import type { SqliteThreadRepository } from './SqliteThreadRepository';
import { ThreadError, type Thread } from './Thread';
import type { ThreadArchiveService } from './ThreadArchiveService';

/** A reference's title is shorter than an issue's may be. */
const REFERENCE_TITLE_MAX = 200;

export interface IssueSubthreadDeps {
  threads: Pick<SqliteThreadRepository, 'find' | 'create'>;
  archive: Pick<ThreadArchiveService, 'underParent'>;
  references: Pick<SqliteThreadReferenceRepository, 'findIssueThreads' | 'add'>;
  projects: Pick<IProjectRepository, 'findById'>;
}

export interface IssueSubthread {
  threadId: number;
  created: boolean;
  archived: boolean;
}

/** The host the repository's issues are on. */
function hostOf({ url }: ProjectRepository): string | null {
  if (URL.canParse(url)) {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.host;
  }
  return parseRemoteUrl(url).host;
}

function isRegistered(url: string, projectId: number, projects: IssueSubthreadDeps['projects']): boolean {
  const issue = issueRepositoryOf(url);
  if (!issue) return false;
  return projects.findById(projectId)!.repositories.some((repo) => (
    hostOf(repo)?.toLowerCase() === issue.host.toLowerCase()
    && `${repo.owner}/${repo.repoName}`.replace(/\.git$/i, '').toLowerCase() === issue.repository.toLowerCase()
  ));
}

/**
 * The subthread of `parent` for an issue: the one there is (also an archived one), or a new one, made with its reference in
 * one transaction under the parent's lock, so that asking again makes no second. The issue's text was written by someone
 * outside: the new thread is `untrusted` and holds it, so that a person is shown it before a run is given it.
 */
export async function addIssueSubthread(
  parent: Thread, { url, title, body }: { url: string; title: string; body: string | null }, deps: IssueSubthreadDeps,
): Promise<IssueSubthread> {
  const { projectId } = parent;
  if (projectId === null) throw new ThreadError('project_required', 'An issue needs a thread of a project');
  if (!isRegistered(url, projectId, deps.projects)) {
    throw new ThreadError('repository_not_registered', 'The issue is not of a repository registered with the project');
  }
  return deps.archive.underParent(parent.id, () => {
    const found = deps.references.findIssueThreads(url).find(({ id }) => deps.threads.find(id)?.parentId === parent.id);
    if (found) return { threadId: found.id, created: false, archived: found.archived };
    const { id } = deps.threads.create({ title, projectId, parentId: parent.id, outside: true, description: body || null });
    deps.references.add(id, issueReferenceOf({ url, title: title.slice(0, REFERENCE_TITLE_MAX) }), { kind: 'operator' });
    return { threadId: id, created: true, archived: false };
  });
}
