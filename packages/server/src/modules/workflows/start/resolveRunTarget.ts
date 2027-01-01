import type { WorkflowRunRequest } from '@azito/contract';
import { invalidWorkingDirectoryReason } from '../../../shared/os/hostPath';
import { normalizeBranchRef, rejectQualifiedBranchInput } from '../../git/assertSafeGitArgs';
import { originBranchName } from '../../git/namedBranchRef';
import { assertDirectoryContained } from '../../git/PathContainment';
import type { IProjectRepository } from '../../projects/Project';
import { resolveInputPolicy, type IProjectServerRepository } from '../../projects/ProjectServer';
import type { SqliteProjectSecretRepository } from '../../projects/SqliteProjectSecretRepository';
import type { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import type { IServerRepository, ServerConfig } from '../../servers/Server';
import type { ThreadTask } from '../../tasks/Task';
import { isDistributionRequired, resolveExecutionRepositoryEntry } from '../../tasks/execution/DistributionHelper';
import { resolveAndDetectBaseBranch, resolveTaskServerName } from '../../tasks/execution/TaskExecutionEnv';
import { describeRepository, hashSecretNameSet } from '../../tasks/execution/targetDigests';
import type { RunTarget } from '../snapshot/RunSnapshotContent';
import { checkWorkspace, type Workspace, type WorkspaceDeps } from './checkWorkspace';
import { problem, type StartProblem } from './problems';

/** Why no conversation of the project can start in its folder on the server (the folder, the user's trust), or null. */
export type ProjectFolderRefusal = (projectId: number, serverName: string) => Promise<{ code: string; message: string; detail?: string } | null>;

export interface RunTargetDeps extends WorkspaceDeps {
  projectRepo: IProjectRepository;
  projectServerRepo: IProjectServerRepository;
  serverRepo: IServerRepository;
  projectSecretRepo: Pick<SqliteProjectSecretRepository, 'findByProject'>;
  folderRefusal: ProjectFolderRefusal;
  runs: Pick<SqliteRunRepository, 'lastWorktree'>;
}

export interface ResolvedRunTarget {
  target: RunTarget;
  uncommittedFiles: number | null;
  /** The names `target.secrets` is the digest of. */
  secretNames: string[];
  problems: StartProblem[];
}

/** What a run's target is read from the thread. */
export type RunSubject = Pick<ThreadTask,
  'id' | 'projectId' | 'serverName' | 'workingDirectory' | 'branch' | 'baseBranch' | 'targetBranch'
  | 'title' | 'description' | 'skipPr' | 'selfReviewMaxAttempts' | 'inputTrust'>;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The rule of every new branch-shaped input: a plain branch name, which git cannot read as an option. */
export function branchProblems(request: Pick<WorkflowRunRequest, 'baseBranch' | 'workBranch'>): StartProblem[] {
  return [request.baseBranch, request.workBranch].flatMap((branch) => {
    if (branch === undefined) return [];
    const reason = branch.startsWith('-') ? 'a branch name cannot start with "-"' : rejectQualifiedBranchInput(branch);
    return reason === null ? [] : [problem('invalid_branch', `${branch}: ${reason}`, branch)];
  });
}

/** Why a run cannot work on the server, or null. */
export function serverProblem(serverName: string | null, server: ServerConfig | null): StartProblem | null {
  if (serverName === null) return problem('server_required', 'Name the server to run on');
  if (!server) return problem('server_not_found', `Server not found: ${serverName}`, serverName);
  if (server.isolationIntent) return problem('isolated_server', 'Workflows do not run on an isolated server', serverName);
  if (server.type !== 'local') return problem('server_unsupported', 'Workflows run on the hub\'s own server only', serverName);
  return null;
}

export interface RunFolder {
  /** The folder asked for or held by the thread; null: the project's own. */
  workingDirectory: string | null;
  /** The project's registered folder on the server. */
  allowedRoot: string | null;
  /** The folder as it was just asked for, whose spelling is checked too. */
  asked: string | undefined;
}

/** Why no run of the project can work in the folder on the server, or null. */
export async function folderProblem(
  projectId: number, server: ServerConfig, { workingDirectory, allowedRoot, asked }: RunFolder,
  deps: Pick<RunTargetDeps, 'folderRefusal' | 'transportFactory'>,
): Promise<StartProblem | null> {
  const refusal = await deps.folderRefusal(projectId, server.name);
  if (refusal) return { stepId: null, ...refusal };
  if (workingDirectory === null) return null;
  try {
    const invalid = asked === undefined ? null : invalidWorkingDirectoryReason(deps.transportFactory.getFileOps(server).platform, asked);
    if (invalid) throw new Error(invalid);
    await assertDirectoryContained(deps.transportFactory.getFileOps(server), { target: workingDirectory, allowedRoot: allowedRoot! }, 'The folder');
  } catch (err) {
    return problem('outside_project', messageOf(err), workingDirectory);
  }
  return null;
}

/** Why the server does not take the thread's text, or null. `external` is what a run would carry from outside. */
export function inputPolicyProblem(
  task: Pick<ThreadTask, 'inputTrust' | 'projectId'>, serverName: string | null, external: RunTarget['task']['external'],
  projectServerRepo: IProjectServerRepository,
): StartProblem | null {
  const untrusted = task.inputTrust === 'untrusted' || external !== undefined;
  return untrusted && task.projectId !== null && serverName !== null
    && resolveInputPolicy(projectServerRepo.find(task.projectId, serverName)) === 'deny'
    ? problem('input_policy_deny', 'This server does not take text written by someone outside', serverName)
    : null;
}

/**
 * Where a run of the thread would work and on what. It means what the manifest of a Unit run means
 * (`resolveExecutionManifest`): what is asked now, else what the thread holds, else the project's registration.
 */
export async function resolveRunTarget(task: RunSubject, request: WorkflowRunRequest, deps: RunTargetDeps): Promise<ResolvedRunTarget> {
  const { projectId } = task;
  const project = projectId === null ? null : deps.projectRepo.findById(projectId);
  const serverName = projectId === null ? null : request.serverName ?? resolveTaskServerName({ projectId, serverName: task.serverName }, deps.projectServerRepo);
  const projectServer = projectId === null || serverName === null ? null : deps.projectServerRepo.find(projectId, serverName);
  const server = serverName === null ? null : deps.serverRepo.findByName(serverName);
  const problems = branchProblems(request);
  // As the run reads them (`StepWorkspace`): an empty stored value is none.
  const workingDirectory = request.workingDirectory || task.workingDirectory || null;
  const storedBranch = task.branch ? normalizeBranchRef(task.branch) : null;
  let baseBranch: string | null = null;
  let workspace: Workspace = { continues: null, problems: [] };
  // Where the PR goes: where the thread says, else the branch the work starts from when `origin` has it; empty: the
  // repository's default branch.
  let targetBranch = task.targetBranch ?? '';

  if (projectId !== null) {
    const refused = serverProblem(serverName, server);
    if (refused) problems.push(refused);

    const usable = server && !server.isolationIntent && server.type === 'local' ? server : null;
    const allowedRoot = projectServer?.workingDirectory ?? null;
    const workingDir = workingDirectory ?? allowedRoot;
    let folderOk = false;
    if (usable) {
      const found = await folderProblem(projectId, usable, { workingDirectory, allowedRoot, asked: request.workingDirectory }, deps);
      if (found) problems.push(found);
      else folderOk = true;
    }
    const asked = { baseBranch: request.baseBranch ?? task.baseBranch };
    const transport = folderOk && usable ? deps.transportFactory.getTransport(usable) : null;
    baseBranch = await resolveAndDetectBaseBranch(asked, projectServer, project, transport, workingDir);
    if (baseBranch === null && usable) problems.push(problem('no_base_branch', 'There is no branch to work from'));

    if (request.workspace !== undefined && folderOk && usable && baseBranch !== null && problems.length === 0) {
      workspace = await checkWorkspace({
        mode: request.workspace,
        taskId: task.id,
        server: usable,
        workingDir: workingDir!,
        allowedRoot: allowedRoot!,
        workBranch: request.workBranch ?? (request.workspace === 'new' ? storedBranch : null),
        baseBranch,
        previous: deps.runs.lastWorktree(task.id),
      }, deps);
    }
    if (targetBranch === '' && transport && baseBranch !== null && workspace.problems.length === 0) {
      targetBranch = await originBranchName(transport, workingDir!, baseBranch) ?? '';
    }
  }

  const repository = projectId === null ? null : resolveExecutionRepositoryEntry(server, projectServer, project);
  const secretNames = projectId === null || server?.isolationIntent
    ? []
    : deps.projectSecretRepo.findByProject(projectId).map((secret) => secret.name).sort();
  const { continues } = workspace;

  return {
    uncommittedFiles: continues?.uncommittedFiles ?? null,
    secretNames,
    problems: [...problems, ...workspace.problems],
    target: {
      server: {
        name: serverName,
        workingDirectory: projectServer?.workingDirectory ?? null,
        branch: projectServer?.branch ?? null,
        type: server?.type ?? null,
        host: server?.host ?? null,
        agentPort: server?.agentPort ?? null,
        sshHost: server?.sshHost ?? null,
        isolationIntent: server?.isolationIntent ?? false,
        distributeCode: server ? isDistributionRequired(server, projectServer) : false,
        distributionRepositoryId: projectServer?.distributionRepositoryId ?? null,
      },
      branches: {
        base: baseBranch,
        target: targetBranch,
        work: continues?.branch ?? request.workBranch ?? storedBranch ?? '',
      },
      task: {
        title: task.title,
        description: request.request ?? '',
        workingDirectory,
        skipPr: request.skipPr ?? task.skipPr,
        selfReviewMaxAttempts: task.selfReviewMaxAttempts,
        ...(task.inputTrust === 'untrusted' && { external: { title: task.title, description: task.description ?? '' } }),
      },
      ...(continues && { continues: { path: continues.path, branch: continues.branch } }),
      project: { sidekickPrompt: project?.sidekickPrompt ?? null },
      repository: repository ? describeRepository(repository, deps.projectRepo) : null,
      secrets: { namesDigest: hashSecretNameSet(secretNames) },
    },
  };
}
