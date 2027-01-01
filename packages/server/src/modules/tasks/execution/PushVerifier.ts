import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { ServerConfig } from '../../servers/Server';
import type { ProjectRepositoryWithToken as ProjectRepository } from '../../projects/Project';
import type { CommandSpecOptions } from '../../../shared/exec/commandSpec';
import type { GitProviderService } from '../../git/providers/GitProviderService';
import { runGit } from '../../git/runGit';
import type { IServerTransport } from '../../servers/transport/ServerTransport';

const REMOTE_GIT_TIMEOUT_MS = 15_000;
const LOCAL_GIT_TIMEOUT_MS = 5_000;

export interface BranchHeads {
  localSha: string;
  /** Null: `origin` has no such branch. */
  remoteSha: string | null;
}

/**
 * The commit of the folder and the one `origin` has at `ref` (what `ls-remote --heads` takes). Only reads. Throws where
 * either cannot be read: that is not the same as a branch that is not there.
 */
export async function readBranchHeads(
  transport: IServerTransport, workingDir: string, ref: string, options: CommandSpecOptions, signal?: AbortSignal,
): Promise<BranchHeads> {
  // `workingDir` comes from `assertPathContained`'s resolved output and `ref` from task/worktree metadata — neither is
  // restricted to a safe character set (Issue #27 review finding 2). No shell is involved: both reach git as whole
  // arguments (`workingDir` as the cwd), and `--` keeps a ref that starts with `-` from being an option.
  const local = await runGit(transport, workingDir, ['rev-parse', 'HEAD'], options, signal);
  const remote = await runGit(transport, workingDir, ['ls-remote', '--heads', '--', 'origin', ref], options, signal);
  const localSha = local.stdout.trim();
  if (local.exitCode !== 0 || !localSha) throw new Error('HEAD cannot be read');
  if (remote.exitCode !== 0) throw new Error('origin cannot be read');
  const line = remote.stdout.trim();
  return { localSha, remoteSha: line ? line.slice(0, 40) : null };
}

/** Whether what is checked out is what `origin` has. */
export function isPushed({ localSha, remoteSha }: BranchHeads): boolean {
  return remoteSha !== null && localSha.slice(0, 40) === remoteSha;
}

/**
 * Verifies that a push (and, unless skipped, a PR/MR) has actually landed by
 * comparing local/remote SHAs and checking for an open PR/MR via
 * GitProviderService (no CLI dependency — Issue: git provider abstraction).
 */
export class PushVerifier {
  constructor(private transportFactory: TransportFactory, private gitProvider: GitProviderService) {}

  async verifyPushCompleted(
    server: ServerConfig,
    workingDir: string,
    branch: string,
    skipPr?: boolean,
    repo?: ProjectRepository | null,
  ): Promise<boolean> {
    try {
      const timeoutMs = server.type === 'local' ? LOCAL_GIT_TIMEOUT_MS : REMOTE_GIT_TIMEOUT_MS;
      const heads = await readBranchHeads(this.transportFactory.getTransport(server), workingDir, branch, { timeoutMs });
      if (!isPushed(heads)) return false;

      if (skipPr) return true;
      // No repository info to check against: skip PR verification and rely on
      // push confirmation alone. Behavior change from the old CLI-based
      // implementation, which could verify a PR without registered repo info
      // (gh/glab inferred the repo from the git remote in the working dir);
      // the API path deliberately does not re-implement that inference — it
      // would be a hidden fallback. Register the repository (owner/repoName)
      // on the AZITO project to re-enable PR verification.
      if (!repo || !repo.owner || !repo.repoName) return true;

      const pr = await this.gitProvider.findPullRequestByBranch(repo, branch);
      return pr !== null;
    } catch {
      return false;
    }
  }

  async verifyHubPushCompleted(
    repo: ProjectRepository | null,
    branch: string,
    expectedSha: string,
  ): Promise<boolean> {
    if (!repo || !repo.owner || !repo.repoName) return false;
    try {
      const remoteSha = await this.gitProvider.getBranchHeadSha(repo, branch);
      return remoteSha === expectedSha;
    } catch {
      return false;
    }
  }
}
