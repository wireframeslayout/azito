import type { AutomationPreviewView } from '@azito/contract';
import type { Principal } from '../../shared/auth/Principal';
import { describeRepository, type RepositoryIdentity } from '../tasks/execution/targetDigests';
import type { DescribedRun } from '../workflows/start/describeRun';
import type { StartProblem } from '../workflows/start/problems';
import { targetView } from '../workflows/start/previewView';
import { auditAutomation, automationNotFound, automationView, type Automation, type AutomationAudit } from './Automation';
import { describeAutomationRun, type DescribeAutomationRunDeps } from './describeAutomationRun';
import type { IssueBaseline } from './issues/enableBaseline';
import { previewContents, repositoryView } from './previewContents';
import { hashAutomationSettings } from './settingsFingerprint';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

export interface AutomationPreviewDeps extends DescribeAutomationRunDeps {
  repo: Pick<SqliteAutomationRepository, 'find' | 'approved'>;
  auditLog: AutomationAudit;
  baseline: Pick<IssueBaseline, 'counts'>;
}

/** What a person is shown of the settings and is kept as what they approved. */
export type ApprovedView = Pick<AutomationPreviewView, 'workflow' | 'steps' | 'target' | 'issueRepository' | 'contents'>;

export interface AutomationLook {
  described: DescribedRun;
  problems: StartProblem[];
  /** How long the provider asked to be left alone while it was looked at. */
  retryAfterMs: number | null;
  issueRepository: RepositoryIdentity | null;
  /** Of the settings. Null while there are problems. */
  fingerprint: string | null;
}

/** The repository whose issues the automation reads; null for one that reads none or whose repository is gone. */
export function issueRepositoryOf({ projectId, target }: Automation, projectRepo: AutomationPreviewDeps['projectRepo']): RepositoryIdentity | null {
  if (target.kind !== 'issues') return null;
  const repository = projectRepo.findById(projectId)?.repositories.find((repo) => repo.id === target.repositoryId);
  return repository ? describeRepository(repository, projectRepo) : null;
}

/** What an automation would run as it is set up now, and the fingerprint a person turns it on by. */
export class AutomationPreview {
  constructor(private readonly deps: AutomationPreviewDeps) {}

  async preview(id: number, actor: Principal): Promise<AutomationPreviewView> {
    const automation = this.deps.repo.find(id);
    if (!automation) throw automationNotFound(id);
    const view = await this.show(automation);
    const { target } = automation;
    const issues = target.kind === 'issues' ? { issues: await this.deps.baseline.counts(id, target) } : {};
    auditAutomation(this.deps.auditLog, actor, 'automation.previewed', automation);
    return { ...view, ...issues };
  }

  async show(automation: Automation): Promise<AutomationPreviewView> {
    const { described, problems, issueRepository, fingerprint } = await this.look(automation, {
      title: automation.name,
      // An issue's text is each run's own.
      request: automation.target.kind === 'fixed' ? automation.target.request : '',
    });
    const approved = this.deps.repo.approved(automation.id);
    return {
      automation: automationView(automation, new Date()),
      fingerprint,
      workflow: described.workflow,
      steps: described.steps,
      target: targetView(described.target, described.uncommittedFiles),
      issueRepository: issueRepository && repositoryView(issueRepository),
      contents: described.snapshot && previewContents(described.snapshot, described.secretNames),
      approved: approved && { at: approved.at, ...JSON.parse(approved.view) as ApprovedView },
      problems,
    };
  }

  /** `title` and `request` are what differs from run to run: the fingerprint of the settings does not hold them. */
  async look(automation: Automation, { title, request }: { title: string; request: string }): Promise<AutomationLook> {
    const { described, problems, retryAfterMs } = await describeAutomationRun(automation, {
      title,
      request,
      // What an issue says is always someone else's.
      inputTrust: automation.target.kind === 'issues' ? 'untrusted' : 'trusted',
    }, this.deps);
    const issueRepository = issueRepositoryOf(automation, this.deps.projectRepo);
    const { trigger, target, maxParallel } = automation;
    const fingerprint = problems.length === 0 && described.snapshot
      ? hashAutomationSettings(described.snapshot, { trigger, target, maxParallel, issueRepository })
      : null;
    return { described, problems, retryAfterMs, issueRepository, fingerprint };
  }
}
