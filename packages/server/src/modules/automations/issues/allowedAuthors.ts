// The authors whose issues start without approval: the service's users by number, on one host.
import type { AutomationCreate } from '@azito/contract';
import type { GitProviderService } from '../../git/providers/GitProviderService';
import type { ProjectRepositoryWithToken } from '../../projects/Project';
import type { FieldProblem } from '../Automation';
import type { IssuesTarget } from './issueInput';
import { READ_REQUEST_MS, readFailure } from './readOpenIssues';

export type AllowedAuthor = IssuesTarget['allowedAuthors'][number];
export type AuthorEntry = Extract<AutomationCreate['target'], { kind: 'issues' }>['allowedAuthors'][number];

/** Which service the repository is on, as `GitHubClient` / `GitLabClient` take its address. */
export function serviceOf({ provider, url }: ProjectRepositoryWithToken): { provider: AllowedAuthor['provider']; host: string } {
  const kind = provider === 'gitlab' ? 'gitlab' : 'github';
  const dotCom = kind === 'gitlab' ? 'gitlab.com' : 'github.com';
  try {
    return { provider: kind, host: url ? new URL(url).host : dotCom };
  } catch {
    return { provider: kind, host: dotCom };
  }
}

const isOf = (author: AllowedAuthor, service: Pick<AllowedAuthor, 'provider' | 'host'>): boolean => (
  author.provider === service.provider && author.host === service.host
);

/** The one of the list who has this number on the repository's service; its kind is left for the caller to compare. */
export function selectedAuthor(
  repository: ProjectRepositoryWithToken, authors: AllowedAuthor[], userId: number | null,
): AllowedAuthor | null {
  if (userId === null) return null;
  const service = serviceOf(repository);
  return authors.find((author) => isOf(author, service) && author.userId === userId) ?? null;
}

const problem = (code: string, message: string): FieldProblem => ({ field: 'target.allowedAuthors', code, message });

/**
 * A name is looked up once, when the author is chosen. One already chosen is kept only if the automation holds that very
 * user: its name is not looked up again, as someone else may have taken it since.
 */
export async function resolveAuthors(
  repository: ProjectRepositoryWithToken, entries: AuthorEntry[], kept: AllowedAuthor[],
  reader: Pick<GitProviderService, 'getUserByLogin'>,
): Promise<{ authors: AllowedAuthor[]; problems: FieldProblem[] }> {
  const service = serviceOf(repository);
  const authors = new Map<number, AllowedAuthor>();
  const problems: FieldProblem[] = [];
  for (const entry of entries) {
    if ('userId' in entry) {
      const held = isOf(entry, service)
        ? kept.find((author) => isOf(author, service) && author.userId === entry.userId && author.kind === entry.kind)
        : undefined;
      if (held) authors.set(held.userId, held);
      else problems.push(problem('author_not_chosen', `Choose "${entry.login}" again, by name: it is not of this repository's service`));
      continue;
    }
    try {
      const found = await reader.getUserByLogin(repository, entry.login, { signal: AbortSignal.timeout(READ_REQUEST_MS) });
      if (found) authors.set(found.id, { ...service, userId: found.id, kind: found.kind, login: found.login });
      else problems.push(problem('author_not_found', `There is no user "${entry.login}" who can be chosen`));
    } catch (err) {
      problems.push(problem('author_unreadable', `"${entry.login}" cannot be looked up (${readFailure(err)}): try again`));
    }
  }
  return { authors: [...authors.values()].sort((a, b) => a.userId - b.userId), problems };
}
