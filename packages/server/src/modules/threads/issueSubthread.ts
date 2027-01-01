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
function hostOf({ url }: Pick<ProjectRepository, 'url'>): string | null {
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

type RepositoryPlace = Pick<ProjectRepository, 'provider' | 'url' | 'owner' | 'repoName'>;

/** The repositories among these on services whose issues can be read. */
function registeredAmong(repositories: readonly RepositoryPlace[]): Registered[] {
  return repositories.flatMap((repo) => (repo.provider === 'other' ? [] : [{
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
 * The number of the issue of `repository` a thread was made from, or null: also of an issue of another repository.
 * `repositories` are the project's, which say whether a short form can be told to mean this one.
 */
export function issueNumberIn(
  thread: { source: string; sourceRef: string | null }, repository: RepositoryPlace, repositories: readonly RepositoryPlace[],
): number | null {
  const [target] = registeredAmong([repository]);
  const { source, sourceRef } = thread;
  if (!target?.host || source === 'local' || sourceRef === null) return null;
  // A URL may go on past the number (a comment's anchor): the number is the one the URL is read to name.
  const at = issueAt(sourceRef);
  if (at && (at.host.toLowerCase() !== target.host || at.repository.toLowerCase() !== target.path)) return null;
  const number = /#(\d+)$/.exec(at?.key ?? sourceRef)?.[1];
  if (number === undefined) return null;
  const issue = at ?? { host: target.host, key: `${target.path}#${number}` };
  return isFrom({ source, sourceRef }, issue, target, registeredAmong(repositories)) ? Number(number) : null;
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
  const registered = registeredAmong(deps.projects.findById(projectId)!.repositories);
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
