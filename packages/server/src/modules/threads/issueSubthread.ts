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
  references: Pick<SqliteThreadReferenceRepository, 'add' | 'syncAutomatic'>;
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

interface Registered {
  provider: 'github' | 'gitlab';
  host: string | undefined;
  /** `owner/repo`, in lower case. */
  path: string;
}

/** The project's repositories on services whose issues can be read. */
function registeredOf(projectId: number, projects: IssueSubthreadDeps['projects']): Registered[] {
  return projects.findById(projectId)!.repositories.flatMap((repo) => (repo.provider === 'other' ? [] : [{
    provider: repo.provider,
    host: hostOf(repo)?.toLowerCase(),
    path: `${repo.owner}/${repo.repoName}`.replace(/\.git$/i, '').toLowerCase(),
  }]));
}

/**
 * Whether the issue is the one a thread says it is from: by its URL, or as `owner/repo#12`, which a task imported or linked
 * to an issue keeps. That names no host, so it is taken only where the project's repositories of that name are all on the
 * issue's.
 */
function isFrom(
  { source, sourceRef }: { source: string; sourceRef: string }, issue: { host: string; key: string },
  repository: Registered, registered: readonly Registered[],
): boolean {
  if (issueAt(sourceRef)) return issueAt(sourceRef)!.key === issue.key;
  const number = issue.key.slice(issue.key.lastIndexOf('#'));
  return source === repository.provider
    && sourceRef.toLowerCase().replace(/\.git(?=#)/, '') === `${repository.path}${number}`
    && registered.every((other) => (
      other.provider !== repository.provider || other.path !== repository.path || other.host === issue.host.toLowerCase()
    ));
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
  const registered = registeredOf(projectId, deps.projects);
  const repository = issue && registered.find((each) => (
    each.host === issue.host.toLowerCase() && each.path === issue.repository.toLowerCase()
  ));
  if (!issue || !repository) {
    throw new ThreadError('repository_not_registered', 'The issue is not of a repository registered with the project');
  }
  return deps.archive.underParent(parent.id, () => {
    const found = deps.threads.madeFrom(parent.id).find((thread) => isFrom(thread, issue, repository, registered));
    if (found) return { threadId: found.id, created: false, archived: found.archived };
    const { id } = deps.threads.create({
      title, projectId, parentId: parent.id, outside: true, description: body || null,
      issue: { source: repository.provider, url },
    });
    // Added for its title, then marked as the reference that comes from the thread's own issue, which cannot be removed.
    deps.references.add(id, issueReferenceOf({ url, title: title.slice(0, REFERENCE_TITLE_MAX) }), { kind: 'operator' });
    deps.references.syncAutomatic(id);
    return { threadId: id, created: true, archived: false };
  });
}
