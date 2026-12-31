// The issue of an approved fire, read again just before it is started. Nothing is written here.
import { GitProviderHttpError, type RemoteIssue } from '../../git/providers/types';
import type { IProjectRepository, ProjectRepositoryWithToken } from '../../projects/Project';
import type { FireInput, FireIssue } from '../AutomationFire';
import { hasAllLabels, issueInput, issueWords, repositoryName, type IssuesTarget } from './issueInput';
import { READ_REQUEST_MS, readFailure, type IssueReader } from './readOpenIssues';

export interface RecheckDeps {
  reader: Pick<IssueReader, 'getIssue' | 'isPublicRepository' | 'getIssueProvenance'>;
  projectRepo: Pick<IProjectRepository, 'findRepositoryById'>;
  warn(message: string): void;
}

export type Recheck =
  | { type: 'same'; issue: RemoteIssue; repository: ProjectRepositoryWithToken }
  | { type: 'changed'; input: FireInput }
  | { type: 'too_large' }
  | { type: 'gone'; reason: 'issue_closed' | 'label_removed' | 'issue_gone' | 'repository_moved' }
  | { type: 'unreadable'; retryAfterMs: number | null };

const unreadable = (err: unknown, deps: RecheckDeps): Extract<Recheck, { type: 'unreadable' }> => {
  deps.warn(`[automations] an issue could not be read again (${readFailure(err)})`);
  return { type: 'unreadable', retryAfterMs: err instanceof GitProviderHttpError ? err.retryAfterMs : null };
};

/** A 404 also answers a key that lost its access: the issue is gone only if the repository itself is still read. */
async function refused(err: unknown, repository: ProjectRepositoryWithToken, deps: RecheckDeps): Promise<Recheck> {
  if (!(err instanceof GitProviderHttpError)) return unreadable(err, deps);
  if (err.status >= 300 && err.status < 400) return { type: 'gone', reason: 'repository_moved' };
  if (err.status === 410) return { type: 'gone', reason: 'issue_gone' };
  if (err.status !== 404) return unreadable(err, deps);
  try {
    await deps.reader.isPublicRepository(repository, { signal: AbortSignal.timeout(READ_REQUEST_MS) });
  } catch (again) {
    return unreadable(again, deps);
  }
  return { type: 'gone', reason: 'issue_gone' };
}

export type Visibility = { type: 'private' | 'public' } | Extract<Recheck, { type: 'unreadable' }>;

/**
 * Whether a repository watched without a label has become public, so that anyone may have written what it holds. One
 * watched by a label is not asked.
 */
export async function becamePublic(target: IssuesTarget, deps: RecheckDeps): Promise<Visibility> {
  if (target.labels.length > 0) return { type: 'private' };
  const repository = deps.projectRepo.findRepositoryById(target.repositoryId);
  if (!repository) return { type: 'unreadable', retryAfterMs: null };
  try {
    const isPublic = await deps.reader.isPublicRepository(repository, { signal: AbortSignal.timeout(READ_REQUEST_MS) });
    return { type: isPublic ? 'public' : 'private' };
  } catch (err) {
    return unreadable(err, deps);
  }
}

export async function recheckIssue(kept: FireIssue, target: IssuesTarget, fetchedAt: string, deps: RecheckDeps): Promise<Recheck> {
  const repository = deps.projectRepo.findRepositoryById(kept.repositoryId);
  if (!repository || repositoryName(repository) !== kept.repository) return { type: 'gone', reason: 'repository_moved' };
  let issue: RemoteIssue;
  try {
    issue = await deps.reader.getIssue(repository, kept.number, {
      fresh: true, noRedirect: true, signal: AbortSignal.timeout(READ_REQUEST_MS),
    });
  } catch (err) {
    return refused(err, repository, deps);
  }
  if (issue.number !== kept.number) return { type: 'gone', reason: 'repository_moved' };
  if (issue.state !== 'open') return { type: 'gone', reason: 'issue_closed' };
  if (!hasAllLabels(repository.provider, target.labels, issue)) return { type: 'gone', reason: 'label_removed' };
  const words = issueWords(issue);
  if (words.title === kept.title && words.body === kept.body) return { type: 'same', issue, repository };
  const { input, tooLarge } = issueInput(repository, issue, fetchedAt);
  return tooLarge ? { type: 'too_large' } : { type: 'changed', input };
}
