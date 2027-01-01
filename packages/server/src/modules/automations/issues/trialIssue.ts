// The issue a person tries an automation on, or has run again: read as it is now, and why it cannot be.
import { GitProviderHttpError, type RemoteIssue } from '../../git/providers/types';
import type { IProjectRepository, ProjectRepositoryWithToken } from '../../projects/Project';
import { AutomationError, type Automation } from '../Automation';
import { fireView, type FireInput } from '../AutomationFire';
import type { SqliteAutomationFireRepository } from '../SqliteAutomationFireRepository';
import { hasAllLabels, issueInput, issueKey, repositoryName, serviceOf, type IssuesTarget } from './issueInput';
import { READ_REQUEST_MS, readFailure, type IssueReader } from './readOpenIssues';

export interface TrialIssueDeps {
  reader: Pick<IssueReader, 'getIssue'>;
  projectRepo: Pick<IProjectRepository, 'findRepositoryById'>;
  fires: Pick<SqliteAutomationFireRepository, 'find' | 'openForIssue'>;
}

/** Which issue: by its number, or as the one an ended fire was of. */
export type TrialIssueSubject = { issue: number } | { rerunOf: number };

export interface TrialIssue {
  input: FireInput;
  sourceKey: string;
  /** What would keep it from being taken on its own. */
  notes: Array<'closed' | 'label_missing'>;
}

const ENDED: readonly string[] = ['ended', 'skipped', 'failed', 'cancelled'];

const refused = (code: string, message: string, status = 409, details?: Record<string, unknown>): AutomationError => (
  new AutomationError(status, code, message, details)
);

/** The number of the issue of an ended fire, read from the repository it was of. */
function numberToRunAgain(
  fireId: number, automationId: number, repository: ProjectRepositoryWithToken, deps: TrialIssueDeps,
): number {
  const fire = deps.fires.find(fireId);
  if (!fire || fire.automationId !== automationId) throw refused('fire_not_found', `Automation ${automationId} has no fire ${fireId}`, 404);
  if (!ENDED.includes(fire.state)) throw refused('fire_not_ended', 'The fire has not ended');
  const kept = fire.input.issue;
  if (!kept) throw refused('fire_has_no_issue', 'The fire was not of an issue');
  if (kept.repositoryId !== repository.id) throw refused('repository_changed', 'The automation reads the issues of another repository now');
  if (kept.repository !== repositoryName(repository)) throw refused('repository_moved', 'The repository is not registered as it was');
  const { provider, host } = serviceOf(repository);
  if (kept.source?.provider !== provider || kept.source.host !== host) {
    throw refused('repository_changed', 'The issue was not read from where the repository is now, or that was not kept');
  }
  return kept.number;
}

async function readIssue(repository: ProjectRepositoryWithToken, number: number, deps: TrialIssueDeps): Promise<RemoteIssue> {
  let issue: RemoteIssue;
  try {
    issue = await deps.reader.getIssue(repository, number, { fresh: true, noRedirect: true, signal: AbortSignal.timeout(READ_REQUEST_MS) });
  } catch (err) {
    const status = err instanceof GitProviderHttpError ? err.status : null;
    if (status === 404 || status === 410) throw refused('issue_not_found', `There is no issue #${number} that can be read`, 404);
    if (status !== null && status >= 300 && status < 400) throw refused('repository_moved', 'The issue or the repository has moved');
    throw refused('issue_unreadable', `The issue cannot be read (${readFailure(err)}): try again`);
  }
  if (issue.number !== number) throw refused('repository_moved', 'The issue or the repository has moved');
  if (issue.isPullRequest) throw refused('not_an_issue', `#${number} is a pull request`);
  return issue;
}

export async function readTrialIssue(
  automation: Automation & { target: IssuesTarget }, subject: TrialIssueSubject, fetchedAt: string, deps: TrialIssueDeps,
): Promise<TrialIssue> {
  const { id, target } = automation;
  const repository = deps.projectRepo.findRepositoryById(target.repositoryId);
  if (!repository) throw refused('repository_not_found', 'The repository is not registered any more');
  const number = 'issue' in subject ? subject.issue : numberToRunAgain(subject.rerunOf, id, repository, deps);
  const sourceKey = issueKey(repository.id, number);
  const assertFree = (): void => {
    const open = deps.fires.openForIssue(id, sourceKey);
    if (open) throw refused('issue_has_open_fire', `A fire of issue #${number} has not ended`, 409, { fire: fireView(open) });
  };
  assertFree();
  const issue = await readIssue(repository, number, deps);
  // Looked at again: the clock may have recorded a fire of it while it was read.
  assertFree();
  const { input, tooLarge } = issueInput(repository, issue, fetchedAt);
  if (tooLarge) throw refused('input_too_large', 'The issue has more words than a run is given');
  return {
    input,
    sourceKey,
    notes: [
      ...(issue.state === 'open' ? [] : ['closed' as const]),
      ...(hasAllLabels(repository.provider, target.labels, issue) ? [] : ['label_missing' as const]),
    ],
  };
}
