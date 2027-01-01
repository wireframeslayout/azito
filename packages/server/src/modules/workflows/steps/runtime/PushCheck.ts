import type { SqliteDatabase } from '../../../../shared/db/Database';
import { GitProviderHttpError, type CreatePullRequestParams } from '../../../git/providers/types';
import type { GitProviderService } from '../../../git/providers/GitProviderService';
import { runGit } from '../../../git/runGit';
import type { IProjectRepository, ProjectRepositoryWithToken } from '../../../projects/Project';
import type { RunRef } from '../../../runs/Run';
import type { IServerRepository } from '../../../servers/Server';
import type { IServerTransport } from '../../../servers/transport/ServerTransport';
import type { TransportFactory } from '../../../servers/transport/TransportFactory';
import type { ITaskRepository } from '../../../tasks/Task';
import { findOrCreatePullRequest, pullRequestContent } from '../../../tasks/execution/PullRequestCreator';
import { isPushed, readBranchHeads } from '../../../tasks/execution/PushVerifier';
import { readBatchPullRequest } from '../../batch/readBatchPullRequest';
import type { RunTarget, WorkflowRunSnapshot } from '../../snapshot/RunSnapshotContent';
import { findOwnPullRequest } from '../recordPullRequest';
import type { PushLack, PushVerdict } from '../pushVerdict';
import type { SqliteStepsRunStore } from '../SqliteStepsRunStore';
import type { StepWorkspace } from './StepWorkspace';

export interface PushCheckDeps {
  db: SqliteDatabase;
  store: Pick<SqliteStepsRunStore, 'snapshot'>;
  taskRepo: Pick<ITaskRepository, 'findByRun' | 'findThreadTask'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  transportFactory: Pick<TransportFactory, 'getTransport'>;
  workspace: Pick<StepWorkspace, 'assertPlace'>;
  projectRepo: Pick<IProjectRepository, 'findRepositoryById' | 'findById'>;
  gitProvider: Pick<GitProviderService, 'findPullRequestByBranch' | 'createPullRequest' | 'hasCredential'>;
  warn(message: string): void;
  /** How long to wait before each further try of what may only have failed for a moment. */
  retryDelaysMs?: readonly number[];
  /** How long one request to the repository is waited for. */
  requestMs?: number;
}

const RETRY_DELAYS_MS = [2_000, 5_000];
const REQUEST_MS = 15_000;
const GIT_OPTIONS = { timeoutMs: 15_000, env: { GIT_TERMINAL_PROMPT: '0' } };

/** Why the hub cannot tell: a code for a person, never what git or the provider said (it may hold a URL with a key). */
class Unverifiable extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const isPassing = (err: unknown): boolean => (
  !(err instanceof GitProviderHttpError) || err.status >= 500 || err.status === 429 || err.retryAfterMs !== null
);

function pause(ms: number, calledOff: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      calledOff.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    calledOff.addEventListener('abort', done);
  });
}

/**
 * Looks whether a push step of a run is done: what is committed is pushed, nothing is left uncommitted, and the work
 * branch has an open PR, which is opened here where there is none. git is only read from.
 */
export class PushCheck {
  constructor(private deps: PushCheckDeps) {}

  /** Does not reject: what cannot be looked at is `unverifiable`. */
  async check(run: RunRef, calledOff: AbortSignal): Promise<PushVerdict> {
    try {
      return await this.look(run, calledOff);
    } catch (err) {
      const code = err instanceof Unverifiable ? err.code : 'check_failed';
      this.deps.warn(`[steps] the push of run ${run.runId} could not be checked: ${code}`);
      return { type: 'unverifiable', code };
    }
  }

  private async look(run: RunRef, calledOff: AbortSignal): Promise<PushVerdict> {
    const snapshot = this.deps.store.snapshot(run);
    if (!snapshot) throw new Unverifiable('snapshot_mismatch');
    const { target } = snapshot;
    await this.assertPlace(run, target);
    const { worktreePath: cwd, worktreeBranch: branch } = this.deps.taskRepo.findByRun(run)!;
    const server = this.deps.serverRepo.findByName(target.server.name!)!;
    const transport = this.deps.transportFactory.getTransport(server);
    const files = await this.uncommitted(transport, cwd!);
    if (files === 0 && await this.commitsAhead(transport, cwd!, target) === 0) {
      // A sub-thread of a batch with nothing to do is done: its batch says that it brought no change.
      return this.isOfBatch(run) ? { type: 'verified', prUrl: null } : { type: 'no_changes' };
    }
    const lacks: PushLack[] = files > 0 ? [{ kind: 'uncommitted', files }] : [];
    if (!await this.pushed(transport, cwd!, branch!, calledOff)) lacks.push({ kind: 'not_pushed' });
    if (lacks.length > 0) return { type: 'missing', lacks };
    if (target.task.skipPr) return { type: 'verified', prUrl: null };
    return this.pullRequest(run, snapshot, branch!, calledOff);
  }

  /** The reasons of the place are words of the hub's; what follows them names paths and is left out. */
  private async assertPlace(run: RunRef, target: RunTarget): Promise<void> {
    try {
      await this.deps.workspace.assertPlace(run, target);
    } catch (err) {
      const code = err instanceof Error ? /^([a-z_]+):/.exec(err.message)?.[1] : undefined;
      throw new Unverifiable(code ?? 'worktree_missing');
    }
  }

  private async git(transport: IServerTransport, cwd: string, args: string[]): Promise<string> {
    const result = await runGit(transport, cwd, ['-c', 'core.fsmonitor=false', ...args], GIT_OPTIONS);
    if (result.exitCode !== 0) throw new Unverifiable('git_failed');
    return result.stdout;
  }

  private async uncommitted(transport: IServerTransport, cwd: string): Promise<number> {
    const status = await this.git(transport, cwd, ['status', '--porcelain', '--untracked-files=all']);
    return status.split('\n').filter((line) => line !== '').length;
  }

  /** The commits of the folder that the branch the work started from does not have, here or on `origin`. */
  private async commitsAhead(transport: IServerTransport, cwd: string, target: RunTarget): Promise<number> {
    const { baseCommit, base } = target.branches;
    const names = baseCommit !== undefined ? [baseCommit] : [base, `origin/${base}`];
    const known: string[] = [];
    for (const name of names) {
      const found = await runGit(transport, cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`], GIT_OPTIONS);
      if (found.exitCode === 0) known.push(found.stdout.trim());
    }
    if (known.length === 0) throw new Unverifiable('no_base_branch');
    return Number((await this.git(transport, cwd, ['rev-list', '--count', 'HEAD', '--not', ...known])).trim());
  }

  private isOfBatch(run: RunRef): boolean {
    return this.deps.db.prepare(
      'SELECT 1 FROM run_item_attempts a JOIN runs r ON r.start_request_id = a.start_request_id WHERE r.id = ?',
    ).get(run.runId) !== undefined;
  }

  private async pushed(transport: IServerTransport, cwd: string, branch: string, calledOff: AbortSignal): Promise<boolean> {
    return this.retrying(calledOff, async () => {
      try {
        return isPushed(await readBranchHeads(transport, cwd, `refs/heads/${branch}`, GIT_OPTIONS));
      } catch {
        throw new Unverifiable('origin_unreadable');
      }
    }, () => true);
  }

  private async retrying<T>(calledOff: AbortSignal, work: () => Promise<T>, again: (err: unknown) => boolean): Promise<T> {
    const delays = this.deps.retryDelaysMs ?? RETRY_DELAYS_MS;
    for (let tried = 0; ; tried += 1) {
      try {
        return await work();
      } catch (err) {
        if (tried >= delays.length || !again(err)) throw err;
        await pause(delays[tried], calledOff);
        if (calledOff.aborted) throw err;
      }
    }
  }

  private within<T>(request: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), this.deps.requestMs ?? REQUEST_MS);
    });
    return Promise.race([request, late]).finally(() => clearTimeout(timer));
  }

  private async pullRequest(run: RunRef, snapshot: WorkflowRunSnapshot, branch: string, calledOff: AbortSignal): Promise<PushVerdict> {
    const { target } = snapshot;
    const asked = target.repository;
    if (!asked?.owner || !asked.repoName) return { type: 'pr_not_checked' };
    const repository = this.deps.projectRepo.findRepositoryById(asked.id);
    // One that has since been pointed elsewhere is not the one the run was started with.
    if (!repository || repository.owner !== asked.owner || repository.repoName !== asked.repoName) {
      throw new Unverifiable('repository_changed');
    }
    const batch = snapshot.batch
      ? readBatchPullRequest(
        this.deps.db, run, snapshot, this.deps.taskRepo, repository,
        this.deps.projectRepo.findById(this.deps.taskRepo.findByRun(run)!.projectId!)!.repositories,
      )
      : null;
    const find = () => this.within(findOwnPullRequest(this.deps.gitProvider, repository, branch));
    if (!this.deps.gitProvider.hasCredential(repository)) {
      // A public repository answers without a key; whatever else comes of it says nothing.
      const seen = await find().catch(() => null);
      return seen ? { type: 'verified', prUrl: seen.htmlUrl } : { type: 'keyless_no_pr', ...(batch && { content: batch }) };
    }
    const content = batch ?? pullRequestContent(run.taskId, target.task);
    return { type: 'verified', prUrl: await this.openPullRequest(repository, { head: branch, base: target.branches.target, ...content }, find, calledOff) };
  }

  /** An empty `base` is the repository's default branch. */
  private async openPullRequest(
    repository: ProjectRepositoryWithToken, asked: CreatePullRequestParams,
    find: () => ReturnType<typeof findOwnPullRequest>, calledOff: AbortSignal,
  ): Promise<string> {
    const params = { ...asked, base: asked.base === '' ? undefined : asked.base };
    // Which request failed; read through an object, as it is written inside the callbacks.
    const at = { step: 'lookup' };
    try {
      const { pr } = await this.retrying(calledOff, () => {
        at.step = 'lookup';
        return findOrCreatePullRequest(find, (made) => {
          if (calledOff.aborted) throw new Unverifiable('called_off');
          at.step = 'create';
          return this.within(this.deps.gitProvider.createPullRequest(repository, made));
        }, params);
      }, (err) => !(err instanceof Unverifiable) && isPassing(err));
      return pr.htmlUrl;
    } catch (err) {
      if (err instanceof Unverifiable) throw err;
      if (isPassing(err)) throw new Unverifiable('pr_unreachable');
      // Refused because one was opened in the meantime, by the agent or by a person.
      const opened = at.step === 'create' ? await find().catch(() => null) : null;
      if (opened) return opened.htmlUrl;
      throw new Unverifiable(`${at.step === 'create' ? 'pr_create_refused' : 'pr_lookup_refused'}: ${(err as GitProviderHttpError).status}`);
    }
  }
}
