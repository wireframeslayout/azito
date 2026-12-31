import { describeRun, type DescribedRun } from '../workflows/start/describeRun';
import { checkRepository } from '../workflows/start/checkWorkspace';
import { problem, type StartProblem } from '../workflows/start/problems';
import type { RunTargetDeps } from '../workflows/start/resolveRunTarget';
import type { SnapshotSourceDeps } from '../workflows/start/snapshotSources';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import type { Automation } from './Automation';
import { checkSettings, type SettingsCheckDeps } from './checkSettings';

export interface DescribeAutomationRunDeps extends RunTargetDeps, SnapshotSourceDeps, Pick<SettingsCheckDeps, 'gitProvider'> {
  threads: Pick<SqliteThreadRepository, 'find'>;
}

/** What the subthread of a run is given. */
export interface RunText {
  title: string;
  request: string;
  inputTrust: 'trusted' | 'untrusted';
}

/** What a run of the automation would be, on a new subthread which holds nothing of its own yet, and why it could not start. */
export async function describeAutomationRun(
  automation: Automation, { title, request, inputTrust }: RunText, deps: DescribeAutomationRunDeps,
): Promise<{ described: DescribedRun; problems: StartProblem[]; retryAfterMs: number | null }> {
  const ofCheck = await checkSettings(automation.projectId, automation, deps);
  const described = await describeRun({
    id: automation.threadId,
    projectId: automation.projectId,
    serverName: null,
    workingDirectory: null,
    branch: null,
    baseBranch: null,
    targetBranch: null,
    title,
    description: null,
    skipPr: false,
    selfReviewMaxAttempts: null,
    inputTrust,
  }, {
    workflow: automation.workflow,
    defaultProfile: automation.defaultProfile,
    serverName: automation.serverName ?? undefined,
    baseBranch: automation.baseBranch ?? undefined,
    request,
  }, deps);
  const ofSettings = ofCheck.problems.map((found) => problem(found.code, found.message, found.field));
  const ofRun = [...described.placeProblems, ...described.contentProblems];
  const thread = deps.threads.find(automation.threadId);
  return {
    described,
    retryAfterMs: ofCheck.retryAfterMs,
    problems: [
      ...(thread?.archivedAt ? [problem('thread_archived', 'The thread is archived: restore it first')] : []),
      // What both found is said once.
      ...ofSettings.filter((found) => !ofRun.some((other) => other.code === found.code)),
      ...ofRun,
      ...(described.placeProblems.length === 0 ? await repositoryProblems(described, deps) : []),
    ],
  };
}

/** A run makes a worktree of its own, so there is no worktree to look at: only what it would be made from. */
async function repositoryProblems({ target }: DescribedRun, deps: DescribeAutomationRunDeps): Promise<StartProblem[]> {
  const { name, workingDirectory } = target.server;
  const server = name === null ? null : deps.serverRepo.findByName(name);
  if (!server || workingDirectory === null || target.branches.base === null) return [];
  try {
    const transport = deps.transportFactory.getTransport(server);
    const found = await checkRepository(transport, deps.worktreeServiceFactory.create(transport), {
      workingDir: workingDirectory, baseBranch: target.branches.base, workBranch: null,
    });
    return 'problem' in found ? [found.problem] : [];
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return [problem('repository_unavailable', message, message)];
  }
}
