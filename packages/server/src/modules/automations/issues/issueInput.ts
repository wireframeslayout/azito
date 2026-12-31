// An issue as an automation takes it: its key, the copy a fire keeps and what a run is told.
import type { AutomationTarget } from '@azito/contract';
import type { RemoteIssue } from '../../git/providers/types';
import type { ProjectRepositoryWithToken } from '../../projects/Project';
import type { FireInput, IssueSource } from '../AutomationFire';

export type IssuesTarget = Extract<AutomationTarget, { kind: 'issues' }>;

/** The most a run is given as its request (`requestText` of the contract). */
export const REQUEST_MAX = 100_000;
/** The title of a thread (`titleSchema` of the contract). */
const THREAD_TITLE_MAX = 200;

export const issueKey = (repositoryId: number, number: number): string => `issue:${repositoryId}#${number}`;

/** What the baseline was made for. */
export const baselineTargetOf = ({ repositoryId, labels }: IssuesTarget): string => JSON.stringify([repositoryId, labels]);

export const repositoryName = ({ owner, repoName }: ProjectRepositoryWithToken): string => `${owner}/${repoName}`;

/** Which service the repository is on, as `GitHubClient` / `GitLabClient` take its address. */
export function serviceOf({ provider, url }: ProjectRepositoryWithToken): IssueSource {
  const kind = provider === 'gitlab' ? 'gitlab' : 'github';
  const dotCom = kind === 'gitlab' ? 'gitlab.com' : 'github.com';
  try {
    return { provider: kind, host: url ? new URL(url).host : dotCom };
  } catch {
    return { provider: kind, host: dotCom };
  }
}

/** Every label asked for is on the issue. GitHub's labels are one whatever their case; GitLab's are not. */
export function hasAllLabels(provider: string, labels: string[], issue: RemoteIssue): boolean {
  const fold = (label: string): string => (provider === 'gitlab' ? label : label.toLowerCase());
  const on = new Set(issue.labels.map((label) => fold(label.name)));
  return labels.every((label) => on.has(fold(label)));
}

/**
 * The one place an issue's words are changed: line ends become `\n` and the title is one line. Everything after works on
 * these strings as they are.
 */
export function issueWords(issue: Pick<RemoteIssue, 'title' | 'body'>): { title: string; body: string } {
  return { title: issue.title.replace(/\r\n|\r|\n/g, ' '), body: (issue.body ?? '').replace(/\r\n?/g, '\n') };
}

/** The first `max` characters: a pair that makes one character is not split. */
const cut = (text: string, max: number): string => [...text].slice(0, max).join('');

/**
 * The copy of an issue a fire keeps. `tooLarge`: its words are more than a run is given, so none of the body is kept.
 * The request is the number, the title and the body, and nothing that sends the agent back to the issue.
 */
export function issueInput(
  repository: ProjectRepositoryWithToken, issue: RemoteIssue, fetchedAt: string,
): { input: FireInput; tooLarge: boolean } {
  const { title, body } = issueWords(issue);
  const request = `#${issue.number} ${title}\n\n${body}`;
  const tooLarge = request.length > REQUEST_MAX;
  return {
    tooLarge,
    input: {
      title: cut(`#${issue.number} ${title}`, THREAD_TITLE_MAX),
      request: tooLarge ? '' : request,
      author: issue.user.login || null,
      fetchedAt,
      issue: {
        repositoryId: repository.id,
        source: serviceOf(repository),
        repository: repositoryName(repository),
        number: issue.number,
        title: tooLarge ? cut(title, THREAD_TITLE_MAX) : title,
        body: tooLarge ? '' : body,
        url: issue.htmlUrl,
      },
    },
  };
}
