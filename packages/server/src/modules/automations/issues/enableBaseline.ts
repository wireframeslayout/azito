// What turning on and a preview read of the issues before anything is written.
import type { RemoteIssue } from '../../git/providers/types';
import type { IProjectRepository, ProjectRepositoryWithToken } from '../../projects/Project';
import { AutomationError, type Automation } from '../Automation';
import { selectedAuthor, serviceOf } from './allowedAuthors';
import { approvalNeed } from './approvalNeed';
import { issueInput, issueKey, baselineTargetOf, type IssuesTarget } from './issueInput';
import { readFailure, readOpenIssues, type IssueReader } from './readOpenIssues';
import type { SqliteAutomationIssueRepository } from './SqliteAutomationIssueRepository';

/** The most issues a baseline holds: with more, turning on is refused rather than some of them taken later. */
export const BASELINE_LIMIT = 1000;
/** The most records of edits a preview reads, and how long it goes on reading them. */
const UNATTENDED_READS = 100;
const UNATTENDED_READ_ALL_MS = 60_000;

export interface IssueBaselineDeps {
  reader: Pick<IssueReader, 'listIssues' | 'getIssueProvenance'>;
  projectRepo: Pick<IProjectRepository, 'findRepositoryById'>;
  issues: Pick<SqliteAutomationIssueRepository, 'seen' | 'baselineTarget'>;
  warn(message: string): void;
}

export interface IssueCounts {
  /** Open issues that bear the labels now. */
  matching: number;
  /** Those of them nothing was made of, which turning on with `includeExisting` takes. */
  unhandled: number;
  overLimit: boolean;
  unattended: {
    count: number;
    authors: Array<{ userId: number; login: string; count: number }>;
    unchecked: number;
    movesPartlyHidden: boolean;
  };
}

type OpenIssues = { issues: Map<number, RemoteIssue>; overLimit: boolean; repository: ProjectRepositoryWithToken };

export class IssueBaseline {
  constructor(private readonly deps: IssueBaselineDeps) {}

  /** Null when it cannot be read. A baseline made for another target says nothing of what was dealt with. */
  async counts(automationId: number, target: IssuesTarget): Promise<IssueCounts | null> {
    let found: OpenIssues;
    try {
      found = await this.read(target, BASELINE_LIMIT);
    } catch (err) {
      this.deps.warn(`[automations] the issues of automation ${automationId} could not be counted (${readFailure(err)})`);
      return null;
    }
    const seen = this.deps.issues.seen(automationId);
    const same = this.deps.issues.baselineTarget(automationId) === baselineTargetOf(target);
    const handled = (number: number): boolean => {
      const why = seen.get(issueKey(target.repositoryId, number));
      return why === 'fired' || (same && why === 'baseline');
    };
    const unhandled = [...found.issues.values()].filter((issue) => !handled(issue.number));
    return {
      matching: found.issues.size,
      unhandled: unhandled.length,
      overLimit: found.overLimit,
      unattended: await this.unattended(unhandled, found.repository, target),
    };
  }

  /** Held to the same question a look of the watch asks. */
  private async unattended(
    issues: RemoteIssue[], repository: ProjectRepositoryWithToken, { allowedAuthors }: IssuesTarget,
  ): Promise<IssueCounts['unattended']> {
    const theirs = issues.filter((issue) => (
      selectedAuthor(repository, allowedAuthors, issue.user.id) && !issueInput(repository, issue, '').tooLarge
    ));
    const authors = new Map<number, { userId: number; login: string; count: number }>();
    const until = AbortSignal.timeout(UNATTENDED_READ_ALL_MS);
    let checked = 0;
    for (const issue of theirs.slice(0, UNATTENDED_READS)) {
      if (until.aborted) break;
      const need = await approvalNeed(issue, repository, allowedAuthors, this.deps);
      checked += 1;
      if (need.required) {
        if (need.retryAfterMs !== null) break;
        continue;
      }
      const counted = authors.get(need.authorId) ?? { userId: need.authorId, login: issue.user.login, count: 0 };
      authors.set(need.authorId, { ...counted, count: counted.count + 1 });
    }
    return {
      count: [...authors.values()].reduce((sum, { count }) => sum + count, 0),
      authors: [...authors.values()],
      unchecked: theirs.length - checked,
      movesPartlyHidden: allowedAuthors.length > 0 && serviceOf(repository).provider === 'gitlab',
    };
  }

  /**
   * The keys of every open issue. Read twice and put together: an issue that leaves the list while pages are read moves
   * the ones after it, and one can then be missed.
   */
  async keys(automation: Automation & { target: IssuesTarget }): Promise<string[]> {
    const { target } = automation;
    const numbers = new Set<number>();
    for (let pass = 0; pass < 2; pass += 1) {
      let found: OpenIssues;
      try {
        found = await this.read(target, BASELINE_LIMIT);
      } catch (err) {
        throw new AutomationError(409, 'issues_unreadable', `The issues cannot be read (${readFailure(err)}): try again`);
      }
      for (const number of found.issues.keys()) numbers.add(number);
      if (found.overLimit || numbers.size > BASELINE_LIMIT) {
        throw new AutomationError(409, 'too_many_issues', `More than ${BASELINE_LIMIT} open issues bear the labels: narrow them`);
      }
    }
    return [...numbers].map((number) => issueKey(target.repositoryId, number));
  }

  private async read(target: IssuesTarget, limit: number): Promise<OpenIssues> {
    const repository = this.deps.projectRepo.findRepositoryById(target.repositoryId);
    if (!repository) throw new AutomationError(409, 'repository_not_found', 'The repository is not registered any more');
    return { ...await readOpenIssues(this.deps.reader, repository, target.labels, limit), repository };
  }
}
