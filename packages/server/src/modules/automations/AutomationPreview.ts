import type { AutomationPreviewView } from '@azito/contract';
import type { Principal } from '../../shared/auth/Principal';
import { sanitizeDiscoveredRemoteUrl } from '../../shared/sanitizeDiscoveredRemoteUrl';
import { describeRepository, type RepositoryIdentity } from '../tasks/execution/targetDigests';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { checkRepository } from '../workflows/start/checkWorkspace';
import { describeRun, type DescribedRun } from '../workflows/start/describeRun';
import { targetView } from '../workflows/start/previewView';
import { problem, type StartProblem } from '../workflows/start/problems';
import type { RunSubject, RunTargetDeps } from '../workflows/start/resolveRunTarget';
import type { SnapshotSourceDeps } from '../workflows/start/snapshotSources';
import { auditAutomation, automationNotFound, automationView, type Automation, type AutomationAudit } from './Automation';
import { checkSettings, type SettingsCheckDeps } from './checkSettings';
import { hashAutomationSettings } from './settingsFingerprint';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

export interface AutomationPreviewDeps extends RunTargetDeps, SnapshotSourceDeps, Pick<SettingsCheckDeps, 'gitProvider'> {
  repo: Pick<SqliteAutomationRepository, 'find'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  auditLog: AutomationAudit;
}

/** The thread a run of the automation gets: a new subthread, which holds nothing of its own yet. */
function runSubject(automation: Automation): RunSubject {
  return {
    id: automation.threadId,
    projectId: automation.projectId,
    serverName: null,
    workingDirectory: null,
    branch: null,
    baseBranch: null,
    targetBranch: null,
    title: automation.name,
    description: null,
    skipPr: false,
    selfReviewMaxAttempts: null,
    // What an issue says is always someone else's text.
    inputTrust: automation.target.kind === 'issues' ? 'untrusted' : 'trusted',
  };
}

/** What an automation would run as it is set up now, and the fingerprint a person turns it on by. */
export class AutomationPreview {
  constructor(private readonly deps: AutomationPreviewDeps) {}

  async preview(id: number, actor: Principal): Promise<AutomationPreviewView> {
    const automation = this.deps.repo.find(id);
    if (!automation) throw automationNotFound(id);
    const settingsProblems = await checkSettings(automation.projectId, automation, this.deps);
    const described = await describeRun(runSubject(automation), {
      workflow: automation.workflow,
      defaultProfile: automation.defaultProfile,
      serverName: automation.serverName ?? undefined,
      baseBranch: automation.baseBranch ?? undefined,
      // An issue's text is each run's own.
      request: automation.target.kind === 'fixed' ? automation.target.request : '',
    }, this.deps);
    const problems = await this.problems(automation, described, settingsProblems.map((found) => problem(found.code, found.message, found.field)));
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
      issueRepository: issueRepository && {
        provider: issueRepository.provider,
        url: sanitizeDiscoveredRemoteUrl(issueRepository.url),
        owner: issueRepository.owner,
        repoName: issueRepository.repoName,
      },
      problems,
    };
  }

  private async problems(automation: Automation, described: DescribedRun, ofSettings: StartProblem[]): Promise<StartProblem[]> {
    const ofRun = [...described.placeProblems, ...described.contentProblems];
    const thread = this.deps.threads.find(automation.threadId);
    return [
      ...(thread?.archivedAt ? [problem('thread_archived', 'The thread is archived: restore it first')] : []),
      // What both found is said once.
      ...ofSettings.filter((found) => !ofRun.some((other) => other.code === found.code)),
      ...ofRun,
      ...(described.placeProblems.length === 0 ? await this.repositoryProblems(described) : []),
    ];
  }

  /** A run makes a worktree of its own, so there is no worktree to look at: only what it would be made from. */
  private async repositoryProblems({ target }: DescribedRun): Promise<StartProblem[]> {
    const { name, workingDirectory } = target.server;
    const server = name === null ? null : this.deps.serverRepo.findByName(name);
    if (!server || workingDirectory === null || target.branches.base === null) return [];
    try {
      const transport = this.deps.transportFactory.getTransport(server);
      const found = await checkRepository(transport, this.deps.worktreeServiceFactory.create(transport), {
        workingDir: workingDirectory, baseBranch: target.branches.base, workBranch: null,
      });
      return 'problem' in found ? [found.problem] : [];
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return [problem('repository_unavailable', message, message)];
    }
  }

  private issueRepository({ projectId, target }: Automation): RepositoryIdentity | null {
    if (target.kind !== 'issues') return null;
    const repository = this.deps.projectRepo.findById(projectId)?.repositories.find((repo) => repo.id === target.repositoryId);
    return repository ? describeRepository(repository, this.deps.projectRepo) : null;
  }
}
