import { hostPathFor } from '@azito/shared';
import { baseCommitProblem } from '../../git/baseCommit';
import type { ThreadTask } from '../../tasks/Task';
import { hashRunSnapshot, parseRunSnapshot } from '../snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { checkWorkspace } from './checkWorkspace';
import { problem, type StartProblem } from './problems';
import { folderProblem, inputPolicyProblem, serverProblem, type RunTargetDeps } from './resolveRunTarget';
import { unsupportedProblems } from './unsupportedProblems';

/** A run that has been checked and is to be made. */
export interface PreparedRun {
  snapshot: WorkflowRunSnapshot;
  /** The project the snapshot was made for. A thread of another one is not started from it, even in the same folder. */
  projectId: number;
  fingerprint: string;
  serverName: string;
  /** The same ID again answers with the run it made. */
  requestId: string;
}

/**
 * The snapshot handed in, held to what a stored one is (a run made with another could never be moved on), or why it is
 * not taken.
 */
export function readPrepared({ snapshot, fingerprint, serverName }: PreparedRun): { snapshot: WorkflowRunSnapshot } | { problem: StartProblem } {
  let read: WorkflowRunSnapshot;
  try {
    read = parseRunSnapshot(JSON.stringify(snapshot));
  } catch (err) {
    return { problem: problem('invalid_snapshot', err instanceof Error ? err.message : String(err)) };
  }
  return hashRunSnapshot(read) === fingerprint && read.target.server.name === serverName
    ? { snapshot: read }
    : { problem: problem('invalid_snapshot', 'The snapshot does not match its fingerprint and server') };
}

/**
 * Why a run can no longer be made from a snapshot prepared earlier: what a start looks at of the hub and the repository
 * as they are now, on the snapshot's own target. Stops at the first kind of reason found.
 */
export async function preparedProblems(
  task: ThreadTask, { snapshot, projectId: preparedFor }: Pick<PreparedRun, 'snapshot' | 'projectId'>, deps: RunTargetDeps,
): Promise<StartProblem[]> {
  const { target } = snapshot;
  const { projectId } = task;
  const serverName = target.server.name;
  const server = serverName === null ? null : deps.serverRepo.findByName(serverName);
  const refused = serverProblem(serverName, server);
  if (refused) return [refused];
  if (projectId === null) return [problem('project_required', 'A workflow needs a thread of a project')];
  if (projectId !== preparedFor) return [problem('project_mismatch', 'The run was prepared for another project')];
  const policy = inputPolicyProblem(task, serverName, target.task.external, deps.projectServerRepo);
  if (policy) return [policy];
  const unsupported = unsupportedProblems(snapshot, task.id, []);
  if (unsupported.length > 0) return unsupported;

  // The run works inside the folder the snapshot holds: it has to be the registered one still.
  const allowedRoot = deps.projectServerRepo.find(projectId, server!.name)?.workingDirectory ?? null;
  if (allowedRoot === null || target.server.workingDirectory === null
    || !hostPathFor(deps.transportFactory.getFileOps(server!).platform).samePath(allowedRoot, target.server.workingDirectory)) {
    return [problem('project_folder_changed', 'The registered folder of the project is not the one the run was prepared for')];
  }
  const { workingDirectory } = target.task;
  const folder = await folderProblem(projectId, server!, { workingDirectory, allowedRoot, asked: undefined }, deps);
  if (folder) return [folder];

  const { base, work, baseCommit } = target.branches;
  if (base === null) return [problem('no_base_branch', 'There is no branch to work from')];
  const workingDir = workingDirectory || allowedRoot;
  const workBranch = work || null;
  if (baseCommit !== undefined) {
    const found = await baseCommitProblem(deps.transportFactory.getTransport(server!), workingDir, baseCommit, workBranch);
    if (found) return [problem(found.code, found.message)];
  }
  const { continues } = target;
  const workspace = await checkWorkspace({
    mode: continues ? 'continue' : 'new',
    taskId: task.id,
    server: server!,
    workingDir,
    allowedRoot,
    workBranch,
    // What a left-over branch is judged against when the worktree is made.
    baseBranch: baseCommit ?? base,
    previous: deps.runs.lastWorktree(task.id),
  }, deps);
  if (workspace.problems.length > 0) return workspace.problems;
  if (continues && (workspace.continues?.path !== continues.path || workspace.continues.branch !== continues.branch)) {
    return [problem('worktree_changed', 'The worktree to go on in is not the one of the run before')];
  }
  return [];
}
