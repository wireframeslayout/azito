import type { AutomationPreviewView } from '@azito/contract';
import type { Principal } from '../../shared/auth/Principal';
import { describeRepository, type RepositoryIdentity } from '../tasks/execution/targetDigests';
import { targetView } from '../workflows/start/previewView';
import { auditAutomation, automationNotFound, automationView, type Automation, type AutomationAudit } from './Automation';
import { describeAutomationRun, type DescribeAutomationRunDeps } from './describeAutomationRun';
import { previewContents, repositoryView } from './previewContents';
import { hashAutomationSettings } from './settingsFingerprint';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

export interface AutomationPreviewDeps extends DescribeAutomationRunDeps {
  repo: Pick<SqliteAutomationRepository, 'find'>;
  auditLog: AutomationAudit;
}

/** What an automation would run as it is set up now, and the fingerprint a person turns it on by. */
export class AutomationPreview {
  constructor(private readonly deps: AutomationPreviewDeps) {}

  async preview(id: number, actor: Principal): Promise<AutomationPreviewView> {
    const automation = this.deps.repo.find(id);
    if (!automation) throw automationNotFound(id);
    const { described, problems } = await describeAutomationRun(automation, {
      title: automation.name,
      // An issue's text is each run's own, and what it says is always someone else's.
      request: automation.target.kind === 'fixed' ? automation.target.request : '',
      inputTrust: automation.target.kind === 'issues' ? 'untrusted' : 'trusted',
    }, this.deps);
    const issueRepository = this.issueRepository(automation);
    const { trigger, target, maxParallel } = automation;
    auditAutomation(this.deps.auditLog, actor, 'automation.previewed', automation);
    return {
      automation: automationView(automation, new Date()),
      fingerprint: problems.length === 0 && described.snapshot
        ? hashAutomationSettings(described.snapshot, { trigger, target, maxParallel, issueRepository })
        : null,
      workflow: described.workflow,
      steps: described.steps,
      target: targetView(described.target, described.uncommittedFiles),
      issueRepository: issueRepository && repositoryView(issueRepository),
      contents: described.snapshot && previewContents(described.snapshot, described.secretNames),
      problems,
    };
  }

  private issueRepository({ projectId, target }: Automation): RepositoryIdentity | null {
    if (target.kind !== 'issues') return null;
    const repository = this.deps.projectRepo.findById(projectId)?.repositories.find((repo) => repo.id === target.repositoryId);
    return repository ? describeRepository(repository, this.deps.projectRepo) : null;
  }
}
