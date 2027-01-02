import { hostPathFor } from '@azito/shared';
import { taskResourceName } from '../../../shared/resourceNames';
import type { IWorktreeService, WorktreeEntry } from '../../git/IWorktreeService';
import { baseBranchRef, namedBranchRef, UnusableBranchNameError } from '../../git/namedBranchRef';
import { leftoverBranch } from '../../git/leftoverBranch';
import { assertDirectoryContained } from '../../git/PathContainment';
import { parsePorcelainStatus } from '../../git/porcelainStatus';
import { combinedOutput, runGit } from '../../git/runGit';
import type { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import type { ServerConfig } from '../../servers/Server';
import type { IServerTransport } from '../../servers/transport/ServerTransport';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import { problem, type StartProblem } from './problems';

export interface WorkspaceDeps {
  transportFactory: TransportFactory;
  worktreeServiceFactory: WorktreeServiceFactory;
}

export interface WorkspaceRequest {
  mode: 'new' | 'continue';
  taskId: number;
  server: ServerConfig;
  workingDir: string;
  /** The project's registered folder: the worktree must be inside it. */
  allowedRoot: string;
  /** The branch asked for; null: none. */
  workBranch: string | null;
  baseBranch: string;
  /** The worktree of the newest run that made one. */
  previous: { path: string; branch: string; serverName: string | null } | null;
}

export interface Workspace {
  continues: { path: string; branch: string; uncommittedFiles: number; untracked: string[] } | null;
  problems: StartProblem[];
}

const refused = (code: string, message: string, detail?: string): Workspace => ({ continues: null, problems: [problem(code, message, detail)] });

export interface RepositoryRequest {
  workingDir: string;
  baseBranch: string;
  /** The branch asked for; null: none. */
  workBranch: string | null;
}

/**
 * Why no run can make a worktree from the folder: it is not a repository, git does not take a branch name, or there is no
 * base branch. Reads only.
 */
export async function checkRepository(
  transport: IServerTransport, worktrees: Pick<IWorktreeService, 'list'>, { workingDir, baseBranch, workBranch }: RepositoryRequest,
): Promise<{ problem: StartProblem } | { entries: WorktreeEntry[] }> {
  const entries = await worktrees.list(workingDir);
  if (entries.length === 0) return { problem: problem('not_a_repository', `${workingDir} is not a git repository`, workingDir) };
  // git's own rule for a branch name, on the host that has to take it.
  for (const branch of [baseBranch, workBranch].filter((name) => name !== null)) {
    const valid = await runGit(transport, workingDir, ['check-ref-format', '--branch', branch]);
    if (valid.exitCode !== 0) return { problem: problem('invalid_branch', `${branch} is not a branch name git takes`, branch) };
  }
  if (await baseBranchRef(transport, workingDir, baseBranch) === null) {
    return { problem: problem('no_base_branch', `There is no branch ${baseBranch} to work from`, baseBranch) };
  }
  if (workBranch !== null) {
    try {
      await namedBranchRef(transport, workingDir, workBranch);
    } catch (err) {
      if (!(err instanceof UnusableBranchNameError)) throw err;
      return { problem: problem('invalid_branch', err.message, workBranch) };
    }
  }
  return { entries };
}

/**
 * A branch of an earlier run of the thread that holds work: the name a run gives its branch is made when it starts, and
 * one of these would be refused then. Null: none.
 */
export async function heldBranch(transport: IServerTransport, dir: string, taskId: number, baseBranch: string): Promise<string | null> {
  const own = await runGit(transport, dir, ['for-each-ref', '--format=%(refname:short)', `refs/heads/task/${taskResourceName(taskId)}-*`]);
  if (own.exitCode !== 0) throw new Error(`git for-each-ref failed: ${combinedOutput(own)}`);
  const base = await baseBranchRef(transport, dir, baseBranch);
  if (base === null) throw new Error(`There is no branch ${baseBranch} to work from`);
  for (const branch of own.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '')) {
    if (await leftoverBranch(transport, dir, branch, base.ref) === 'ahead') return branch;
  }
  return null;
}

/**
 * Whether the worktree the run is to work in can be had, asked before it is started. Reads only: nothing is removed or
 * made again here or later. Does not reject: a worktree that cannot be looked at is a problem of its own.
 */
export async function checkWorkspace(request: WorkspaceRequest, deps: WorkspaceDeps): Promise<Workspace> {
  try {
    return await readWorkspace(request, deps);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return refused('worktree_unavailable', message, message);
  }
}

async function readWorkspace(request: WorkspaceRequest, deps: WorkspaceDeps): Promise<Workspace> {
  const transport = deps.transportFactory.getTransport(request.server);
  const worktrees = deps.worktreeServiceFactory.create(transport);
  const repository = await checkRepository(transport, worktrees, request);
  if ('problem' in repository) return { continues: null, problems: [repository.problem] };
  const { entries } = repository;
  const files = transport.files();
  const api = hostPathFor(files.platform);

  if (request.mode === 'new') {
    const path = await worktrees.plannedPath(request.workingDir, request.taskId);
    if (await files.stat(path) !== null || entries.some((entry) => api.samePath(entry.path, path))) {
      return refused('worktree_exists', `${path} is taken: continue in it, or move or remove it`, path);
    }
    const { workBranch, baseBranch } = request;
    if (workBranch !== null) {
      const holder = entries.find((entry) => entry.branch === workBranch);
      return holder ? refused('branch_in_use', `Branch ${workBranch} is checked out in ${holder.path}`, `${workBranch} (${holder.path})`) : { continues: null, problems: [] };
    }
    const held = await heldBranch(transport, request.workingDir, request.taskId, baseBranch);
    if (held !== null) {
      return refused('branch_exists',
        `The branch of an earlier run still holds work (${held} has commits that are not in ${baseBranch}): `
        + 'choose another work branch name to start, or rename or delete that branch', held);
    }
    return { continues: null, problems: [] };
  }

  const { previous } = request;
  if (previous === null) return refused('no_previous_worktree', 'No run of this thread has left a worktree to continue in');
  if (previous.serverName !== request.server.name) {
    return refused('worktree_other_server', `The worktree of the run before is on ${previous.serverName ?? 'a server that is not recorded'}`, previous.serverName ?? undefined);
  }
  const entry = entries.find((candidate) => api.samePath(candidate.path, previous.path));
  if (!entry || (await files.stat(previous.path))?.kind !== 'directory') {
    return refused('worktree_missing', `${previous.path} is not a worktree of this repository any more`, previous.path);
  }
  if (entry.branch !== previous.branch || (request.workBranch !== null && request.workBranch !== previous.branch)) {
    return refused('branch_changed', `The worktree ${previous.path} of branch ${previous.branch} is on ${entry.branch ?? 'no branch'}, or another branch was asked for`, `${previous.path} (${previous.branch})`);
  }
  try {
    await assertDirectoryContained(files, { target: previous.path, allowedRoot: request.allowedRoot }, 'worktree path');
  } catch (err) {
    return refused('outside_project', err instanceof Error ? err.message : String(err), previous.path);
  }
  const status = await runGit(transport, previous.path, ['status', '--porcelain', '-z', '--untracked-files=all']);
  if (status.exitCode !== 0) throw new Error(`git status failed: ${combinedOutput(status)}`);
  const changes = parsePorcelainStatus(status.stdout);
  const untracked = changes.filter((change) => change.untracked).map((change) => change.path);
  return { continues: { path: previous.path, branch: previous.branch, uncommittedFiles: changes.length, untracked }, problems: [] };
}
