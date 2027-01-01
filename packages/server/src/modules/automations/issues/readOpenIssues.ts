// The open issues of a repository that bear every label, read past what is kept, oldest first.
import type { GitProviderService } from '../../git/providers/GitProviderService';
import { GitProviderHttpError, type RemoteIssue } from '../../git/providers/types';
import type { ProjectRepositoryWithToken } from '../../projects/Project';
import { hasAllLabels } from './issueInput';

export type IssueReader = Pick<GitProviderService, 'listIssues' | 'getIssue' | 'isPublicRepository' | 'getIssueProvenance'>;

/** How long one request may take, and all the pages of one read. */
export const READ_REQUEST_MS = 30_000;
const READ_ALL_MS = 5 * 60_000;
const PER_PAGE = 100;

export interface IssuePage {
  page: number;
  issues: RemoteIssue[];
  last: boolean;
}

/**
 * Page by page from `from`, until there is no more. A page that fails ends the read with its error; the ones before it
 * were handed over. The issues the provider filtered are held to the labels here as well.
 */
export async function* openIssuePages(
  reader: Pick<IssueReader, 'listIssues'>, repository: ProjectRepositoryWithToken, labels: string[], from = 1,
): AsyncGenerator<IssuePage> {
  const all = AbortSignal.timeout(READ_ALL_MS);
  for (let page = from; ; page += 1) {
    const result = await reader.listIssues(repository, {
      state: 'open', labels: labels.join(','), page, perPage: PER_PAGE, fresh: true, oldestFirst: true, noRedirect: true,
      signal: AbortSignal.any([all, AbortSignal.timeout(READ_REQUEST_MS)]),
    });
    const issues = result.issues.filter((issue) => issue.state === 'open' && hasAllLabels(repository.provider, labels, issue));
    yield { page, issues, last: !result.hasMore };
    if (!result.hasMore) return;
  }
}

/** All of them by number, oldest first, or the first ones over `limit` with `overLimit`. */
export async function readOpenIssues(
  reader: Pick<IssueReader, 'listIssues'>, repository: ProjectRepositoryWithToken, labels: string[], limit: number,
): Promise<{ issues: Map<number, RemoteIssue>; overLimit: boolean }> {
  const found = new Map<number, RemoteIssue>();
  const inOrder = (most: number): Map<number, RemoteIssue> => new Map([...found].slice(0, most).sort(([a], [b]) => a - b));
  for await (const { issues } of openIssuePages(reader, repository, labels)) {
    for (const issue of issues) found.set(issue.number, issue);
    if (found.size > limit) return { issues: inOrder(limit), overLimit: true };
  }
  return { issues: inOrder(limit), overLimit: false };
}

/** What is said of a failed read: never what the provider or the request answered, which can quote a key or an address. */
export function readFailure(err: unknown): string {
  if (err instanceof GitProviderHttpError) return `HTTP ${err.status}`;
  return err instanceof Error ? err.name : typeof err;
}
