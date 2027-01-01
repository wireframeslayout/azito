import type { WorkflowRunPreview } from '@azito/contract';
import { runGit } from '../../git/runGit';
import type { GitProviderService } from '../../git/providers/GitProviderService';
import type { IProjectRepository } from '../../projects/Project';
import type { IServerRepository } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { RunTarget, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';

export type PushNotice = WorkflowRunPreview['notices'][number];

export interface PushNoticeDeps {
  serverRepo: IServerRepository;
  transportFactory: TransportFactory;
  projectRepo: Pick<IProjectRepository, 'findRepositoryById'>;
  gitProvider: Pick<GitProviderService, 'hasCredential'>;
}

/** The preview does not wait longer than this to say what it can of the remote. */
const LOOK_TIMEOUT_MS = 2_000;
/** What `git remote get-url` exits with when there is no such remote. */
const NO_SUCH_REMOTE = 2;

/** A URL without a `host:` before its first slash, a `file:` one or a drive letter is a folder, which has no pull requests. */
const isFolder = (url: string): boolean => /^(file:|[a-z]:[\\/])/i.test(url) || !/^[^/\\]+:/.test(url);

/** The host of a remote URL, in the `scheme://` or the `user@host:path` form; null where there is none to read. */
function hostOf(url: string): string | null {
  const host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/]*@)?([^/:]+)/i.exec(url)?.[1] ?? /^(?:[^@/]+@)?([^:/\\]+):/.exec(url)?.[1];
  if (host === undefined) return null;
  // GitHub's SSH over port 443 is GitHub.
  return host.toLowerCase() === 'ssh.github.com' ? 'github.com' : host.toLowerCase();
}

/**
 * Whether the tool the push script runs (`glab` for a registered GitLab repository, else `gh`) is known to work with the
 * remote: GitHub or GitLab on both sides, or the very host of the registered one (GitHub Enterprise, a GitLab of one's own).
 */
function takesPullRequests(url: string, repository: RunTarget['repository']): boolean {
  const tool = repository?.provider ?? 'github';
  if (tool !== 'github' && tool !== 'gitlab') return false;
  const host = hostOf(url);
  if (host === null) return false;
  if (tool === 'github' ? host === 'github.com' : host.includes('gitlab')) return true;
  return repository !== null && host === hostOf(repository.url);
}

/**
 * What the push scripts of the skills (`git push origin`, then `gh`, or `glab` for a registered GitLab repository) would
 * not get through with. The URL may hold a token: it is only sorted here, and nothing of it, nor of an error, is passed on.
 */
async function noticeCode(target: RunTarget, deps: PushNoticeDeps): Promise<PushNotice['code'] | null> {
  const server = deps.serverRepo.findByName(target.server.name!)!;
  // A run that goes on in an earlier worktree pushes from it, and a worktree can have settings of its own.
  const folder = (target.continues?.path ?? target.task.workingDirectory ?? target.server.workingDirectory)!;
  const found = await runGit(deps.transportFactory.getTransport(server), folder, ['remote', 'get-url', '--push', 'origin'], { timeoutMs: LOOK_TIMEOUT_MS });
  if (found.exitCode === NO_SUCH_REMOTE) return 'push_no_remote';
  if (found.exitCode !== 0) return null;
  if (target.task.skipPr) return null;
  const url = found.stdout.trim();
  if (isFolder(url)) return 'pr_not_possible';
  return takesPullRequests(url, target.repository) ? null : 'pr_uncertain';
}

/** Who opens the PR once the branch is pushed: the hub where it has a key to the registered repository. */
function openerOfPr(target: RunTarget, deps: PushNoticeDeps): PushNotice['code'] {
  const asked = target.repository;
  const repository = asked?.owner && asked.repoName ? deps.projectRepo.findRepositoryById(asked.id) : null;
  return repository && deps.gitProvider.hasCredential(repository) ? 'pr_by_hub' : 'pr_by_agent';
}

/** Settles with null after the timeout: a git that does not end is then stopped by its own, which is not waited for. */
async function withinTimeout<T>(look: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([look, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), LOOK_TIMEOUT_MS); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What is to be known before the start about the step of the run that pushes. Asks nothing of the network and refuses
 * nothing: what cannot be read is not said.
 */
export async function pushNotices(snapshot: WorkflowRunSnapshot, deps: PushNoticeDeps): Promise<PushNotice[]> {
  const step = snapshot.steps.find((candidate) => 'verify' in candidate && candidate.verify === 'push');
  const { server, task } = snapshot.target;
  // A thread of no project has no server or folder to look at.
  if (!step || server.name === null || (task.workingDirectory ?? server.workingDirectory) === null) return [];
  try {
    const code = await withinTimeout(noticeCode(snapshot.target, deps));
    // A hub with a key asks the registered repository itself: a folder `origin` that is pushed on to it still gets a PR.
    const registeredOnly = code === 'pr_not_possible' && openerOfPr(snapshot.target, deps) === 'pr_by_hub';
    const found = registeredOnly ? 'pr_uncertain' : code;
    // Neither of the two leaves anything to open a PR for.
    const opens = !task.skipPr && code !== 'push_no_remote' && code !== 'pr_not_possible';
    return [...(found ? [found] : []), ...(opens ? [openerOfPr(snapshot.target, deps)] : [])]
      .map((said) => ({ code: said, stepId: step.id, ...(registeredOnly && { registeredOnly: true as const }) }));
  } catch {
    console.warn('[workflows] the remote of the repository could not be read: the preview says nothing of pushing');
    return [];
  }
}
