import { parseRemoteUrl } from '../git/parseRemoteUrl';
import type { IProjectRepository, ProjectRepository } from '../projects/Project';
import type { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';
import { issueAt, issueReferenceOf } from './references/referenceTarget';
import type { SqliteThreadRepository } from './SqliteThreadRepository';
import { ThreadError, type Thread } from './Thread';
import type { ThreadArchiveService } from './ThreadArchiveService';

/** A reference's title is shorter than an issue's may be. */
const REFERENCE_TITLE_MAX = 200;

export interface IssueSubthreadDeps {
  threads: Pick<SqliteThreadRepository, 'create' | 'madeFrom'>;
  archive: Pick<ThreadArchiveService, 'underParent'>;
  references: Pick<SqliteThreadReferenceRepository, 'add'>;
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

/** The registered repository the issue is of, on a service whose issues can be read. */
function repositoryOf(
  issue: { host: string; repository: string }, projectId: number, projects: IssueSubthreadDeps['projects'],
): { provider: 'github' | 'gitlab' } | null {
  for (const repo of projects.findById(projectId)!.repositories) {
    if (repo.provider === 'other' || hostOf(repo)?.toLowerCase() !== issue.host.toLowerCase()) continue;
    if (`${repo.owner}/${repo.repoName}`.replace(/\.git$/i, '').toLowerCase() === issue.repository.toLowerCase()) {
      return { provider: repo.provider };
    }
  }
  return null;
}

/**
 * The subthread of `parent` made from an issue: the one there is (also an archived one), or a new one, made with its
 * reference in one transaction under the parent's lock, so that asking again makes no second. A subthread that only
 * refers to the issue is about something else. The issue's text was written by someone outside: the new thread is
 * `untrusted` and holds it, so that a person is shown it before a run is given it.
 */
export async function addIssueSubthread(
  parent: Thread, { url, title, body }: { url: string; title: string; body: string | null }, deps: IssueSubthreadDeps,
): Promise<IssueSubthread> {
  const { projectId } = parent;
  if (projectId === null) throw new ThreadError('project_required', 'An issue needs a thread of a project');
  const issue = issueAt(url);
  const repository = issue && repositoryOf(issue, projectId, deps.projects);
  if (!issue || !repository) {
    throw new ThreadError('repository_not_registered', 'The issue is not of a repository registered with the project');
  }
  return deps.archive.underParent(parent.id, () => {
    const found = deps.threads.madeFrom(parent.id).find(({ sourceRef }) => issueAt(sourceRef)?.key === issue.key);
    if (found) return { threadId: found.id, created: false, archived: found.archived };
    const { id } = deps.threads.create({
      title, projectId, parentId: parent.id, outside: true, description: body || null,
      issue: { source: repository.provider, url },
    });
    deps.references.add(id, issueReferenceOf({ url, title: title.slice(0, REFERENCE_TITLE_MAX) }), { kind: 'operator' });
    return { threadId: id, created: true, archived: false };
  });
}
