// What turning on and a preview read of the issues before anything is written.
import type { IProjectRepository } from '../../projects/Project';
import { AutomationError, type Automation } from '../Automation';
import { issueKey, baselineTargetOf, type IssuesTarget } from './issueInput';
import { readFailure, readOpenIssues, type IssueReader } from './readOpenIssues';
import type { SqliteAutomationIssueRepository } from './SqliteAutomationIssueRepository';

/** The most issues a baseline holds: with more, turning on is refused rather than some of them taken later. */
export const BASELINE_LIMIT = 1000;

export interface IssueBaselineDeps {
  reader: Pick<IssueReader, 'listIssues'>;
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
}

export class IssueBaseline {
  constructor(private readonly deps: IssueBaselineDeps) {}

  /** Null when it cannot be read. A baseline made for another target says nothing of what was dealt with. */
  async counts(automationId: number, target: IssuesTarget): Promise<IssueCounts | null> {
    let found: { numbers: number[]; overLimit: boolean };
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
    return { matching: found.numbers.length, unhandled: found.numbers.filter((number) => !handled(number)).length, overLimit: found.overLimit };
  }

  /**
   * The keys of every open issue. Read twice and put together: an issue that leaves the list while pages are read moves
   * the ones after it, and one can then be missed.
   */
  async keys(automation: Automation & { target: IssuesTarget }): Promise<string[]> {
    const { target } = automation;
    const numbers = new Set<number>();
    for (let pass = 0; pass < 2; pass += 1) {
      let found: { numbers: number[]; overLimit: boolean };
      try {
        found = await this.read(target, BASELINE_LIMIT);
      } catch (err) {
        throw new AutomationError(409, 'issues_unreadable', `The issues cannot be read (${readFailure(err)}): try again`);
      }
      for (const number of found.numbers) numbers.add(number);
      if (found.overLimit || numbers.size > BASELINE_LIMIT) {
        throw new AutomationError(409, 'too_many_issues', `More than ${BASELINE_LIMIT} open issues bear the labels: narrow them`);
      }
    }
    return [...numbers].map((number) => issueKey(target.repositoryId, number));
  }

  private async read(target: IssuesTarget, limit: number): Promise<{ numbers: number[]; overLimit: boolean }> {
    const repository = this.deps.projectRepo.findRepositoryById(target.repositoryId);
    if (!repository) throw new AutomationError(409, 'repository_not_found', 'The repository is not registered any more');
    return readOpenIssues(this.deps.reader, repository, target.labels, limit);
  }
}
