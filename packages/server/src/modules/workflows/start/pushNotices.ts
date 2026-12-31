import type { WorkflowRunPreview } from '@azito/contract';
import { parseRemoteUrl } from '../../git/parseRemoteUrl';
import { runGit } from '../../git/runGit';
import type { IServerRepository } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { RunTarget, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';

export type PushNotice = WorkflowRunPreview['notices'][number];

export interface PushNoticeDeps {
  serverRepo: IServerRepository;
  transportFactory: TransportFactory;
}

/** The preview does not wait longer than this to say what it can of the remote. */
const LOOK_TIMEOUT_MS = 2_000;
/** What `git remote get-url` exits with when there is no such remote. */
const NO_SUCH_REMOTE = 2;

/** A URL without a `host:` before its first slash, a `file:` one or a drive letter is a folder, which has no pull requests. */
const isFolder = (url: string): boolean => /^(file:|[a-z]:[\\/])/i.test(url) || !/^[^/\\]+:/.test(url);

/**
 * What the push scripts of the skills (`git push origin`, then `gh`, or `glab` for a registered GitLab repository) would
 * not get through with. The URL may hold a token: it is only sorted here, and nothing of it, nor of an error, is passed on.
 */
async function noticeCode(target: RunTarget, deps: PushNoticeDeps): Promise<PushNotice['code'] | null> {
  const server = deps.serverRepo.findByName(target.server.name!)!;
  const folder = (target.task.workingDirectory ?? target.server.workingDirectory)!;
  const found = await runGit(deps.transportFactory.getTransport(server), folder, ['remote', 'get-url', '--push', 'origin'], { timeoutMs: LOOK_TIMEOUT_MS });
  if (found.exitCode === NO_SUCH_REMOTE) return 'push_no_remote';
  if (found.exitCode !== 0) return null;
  if (target.task.skipPr) return null;
  const url = found.stdout.trim();
  if (isFolder(url)) return 'pr_not_possible';
  return parseRemoteUrl(url).provider === (target.repository?.provider ?? 'github') ? null : 'pr_uncertain';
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
    const code = await noticeCode(snapshot.target, deps);
    return code ? [{ code, stepId: step.id }] : [];
  } catch {
    console.warn('[workflows] the remote of the repository could not be read: the preview says nothing of pushing');
    return [];
  }
}
