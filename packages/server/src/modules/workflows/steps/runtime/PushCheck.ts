import type { PrOtherBase } from '@azito/shared';
import type { SqliteDatabase } from '../../../../shared/db/Database';
import { GitProviderHttpError, type CreatePullRequestParams, type RemotePullRequest } from '../../../git/providers/types';
import type { GitProviderService } from '../../../git/providers/GitProviderService';
import { parsePorcelainStatus } from '../../../git/porcelainStatus';
import { runGit } from '../../../git/runGit';
import type { IProjectRepository, ProjectRepository, ProjectRepositoryWithToken } from '../../../projects/Project';
import type { RunRef } from '../../../runs/Run';
import type { IServerRepository } from '../../../servers/Server';
import type { IServerTransport } from '../../../servers/transport/ServerTransport';
import type { TransportFactory } from '../../../servers/transport/TransportFactory';
import type { ITaskRepository } from '../../../tasks/Task';
import { findOrCreatePullRequest, outsidePullRequestContent, pullRequestContent } from '../../../tasks/execution/PullRequestCreator';
import { isPushed, readBranchHeads, type BranchHeads } from '../../../tasks/execution/PushVerifier';
import { isAsTheHubWroteIt } from '../../batch/batchPullRequest';
import { issueNumberIn } from '../../../threads/issueSubthread';
import { readBatchPullRequest } from '../../batch/readBatchPullRequest';
import type { RunTarget, WorkflowRunSnapshot } from '../../snapshot/RunSnapshotContent';
import { findOwnPullRequest, isRepositoryOfStart, pullRequestUrl } from '../recordPullRequest';
import type { PushFound, PushLack, PushVerdict } from '../pushVerdict';
import { fileList, remembered } from '../stepFiles';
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
  gitProvider: Pick<GitProviderService, 'findPullRequestByBranch' | 'createPullRequest' | 'updatePullRequestBody' | 'getBranchHeadSha' | 'getDefaultBranch' | 'hasCredential'>;
  warn(message: string): void;
  /** How long to wait before each further try of what may only have failed for a moment. */
  retryDelaysMs?: readonly number[];
  /** How long one request to the repository is waited for. */
  requestMs?: number;
}

const RETRY_DELAYS_MS = [2_000, 5_000];
const REQUEST_MS = 15_000;
const GIT_OPTIONS = { timeoutMs: 15_000, env: { GIT_TERMINAL_PROMPT: '0' }, maxOutputBytes: 64 * 1024 * 1024 };
/** How many new files the agent is told by name. */
const TOLD_FILES = 50;

/** What the row of the step says of it. */
export interface PushAsked {
  /** The agent has been told once what was missing. */
  told: boolean;
  /** Where the worktree was when the step began; null when that is not known. */
  since: string | null;
}

interface PushedBranch {
  name: string;
  /** The commit checked out, which `origin` has too. */
  head: string;
}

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
    if (calledOff.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      calledOff.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    calledOff.addEventListener('abort', done);
  });
}

const withFound = (verdict: PushVerdict, found: PushFound): PushVerdict => (
  Object.keys(found.files).length > 0 ? { ...verdict, found } : verdict
);

/**
 * Looks whether a push step of a run is done: what is committed is pushed, nothing is left uncommitted, and the work
 * branch has an open PR, which is opened here where there is none. git is only read from.
 */
export class PushCheck {
  constructor(private deps: PushCheckDeps) {}

  /** Does not reject: what cannot be looked at is `unverifiable`. */
  async check(run: RunRef, calledOff: AbortSignal, asked: PushAsked): Promise<PushVerdict> {
    const found: PushFound = { files: {}, untracked: null };
    try {
      return withFound(await this.look(run, calledOff, asked, found), found);
    } catch (err) {
      const code = err instanceof Unverifiable ? err.code : 'check_failed';
      this.deps.warn(`[steps] the push of run ${run.runId} could not be checked: ${code}`);
      return withFound({ type: 'unverifiable', code }, found);
    }
  }

  /** The commit checked out in a folder of a server; null when it cannot be told. */
  async head(serverName: string, cwd: string): Promise<string | null> {
    try {
      const transport = this.deps.transportFactory.getTransport(this.deps.serverRepo.findByName(serverName)!);
      return (await this.git(transport, cwd, ['rev-parse', '--verify', 'HEAD'])).trim();
    } catch (err) {
      this.deps.warn(`[steps] where ${serverName} was before a push could not be read: ${err instanceof Error ? err.name : 'error'}`);
      return null;
    }
  }

  private async look(run: RunRef, calledOff: AbortSignal, { told, since }: PushAsked, found: PushFound): Promise<PushVerdict> {
    const snapshot = this.deps.store.snapshot(run);
    if (!snapshot) throw new Unverifiable('snapshot_mismatch');
    const { target } = snapshot;
    await this.assertPlace(run, target);
    const { worktreePath: cwd, worktreeBranch: branch } = this.deps.taskRepo.findByRun(run)!;
    const server = this.deps.serverRepo.findByName(target.server.name!)!;
    const transport = this.deps.transportFactory.getTransport(server);
    const { changed, untracked } = await this.uncommitted(transport, cwd!);
    if (untracked.length > 0) {
      found.files.left = fileList(untracked);
      found.untracked = remembered(untracked);
    }
    await this.readAdded(transport, cwd!, since, found);
    const unsaid: PushLack[] = !told && untracked.length > 0
      ? [{ kind: 'untracked', names: untracked.slice(0, TOLD_FILES), total: untracked.length }] : [];
    if (changed === 0 && await this.commitsAhead(transport, cwd!, target) === 0) {
      if (unsaid.length > 0) return { type: 'missing', lacks: unsaid };
      // A sub-thread of a batch with nothing to do is done: its batch says that it brought no change. New files that are
      // still there are not nothing: a person looks.
      return this.isOfBatch(run) && untracked.length === 0 ? { type: 'verified', prUrl: null } : { type: 'no_changes' };
    }
    const lacks: PushLack[] = changed > 0 ? [{ kind: 'uncommitted', files: changed }] : [];
    const heads = await this.heads(transport, cwd!, branch!, calledOff);
    if (!isPushed(heads)) lacks.push({ kind: 'not_pushed' });
    if (lacks.length > 0) return { type: 'missing', lacks: [...lacks, ...unsaid] };
    const verdict: PushVerdict = target.task.skipPr
      ? { type: 'verified', prUrl: null }
      : await this.pullRequest(run, snapshot, { name: branch!, head: heads.localSha }, calledOff);
    if (unsaid.length === 0) return verdict;
    // All that is lacking is said at once: the agent is told only this one time.
    const noPr: PushLack[] = verdict.type === 'keyless_no_pr' ? [{ kind: 'no_pr', content: verdict.content }] : [];
    return { type: 'missing', lacks: [...noPr, ...unsaid] };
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

  /** How many tracked files are changed, and the paths git does not track. */
  private async uncommitted(transport: IServerTransport, cwd: string): Promise<{ changed: number; untracked: string[] }> {
    const entries = parsePorcelainStatus(await this.git(
      transport, cwd, ['status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=untracked'],
    ));
    const untracked = entries.filter((entry) => entry.untracked).map((entry) => entry.path);
    return { changed: entries.length - untracked.length, untracked };
  }

  /** What the commits made since the step began changed. Left out when it cannot be told: the push is judged without it. */
  private async readAdded(transport: IServerTransport, cwd: string, since: string | null, found: PushFound): Promise<void> {
    if (since === null) return;
    const diff = await runGit(transport, cwd, [
      '-c', 'core.fsmonitor=false', 'diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv',
      '--end-of-options', since, 'HEAD', '--',
    ], GIT_OPTIONS);
    if (diff.exitCode !== 0) return;
    const names = diff.stdout.split('\0').filter((name) => name !== '');
    if (names.length > 0) found.files.added = fileList(names);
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

  /** What is checked out and what `origin` has. A stop ends the git that asks `origin`. */
  private async heads(transport: IServerTransport, cwd: string, branch: string, calledOff: AbortSignal): Promise<BranchHeads> {
    return this.retrying(calledOff, async () => {
      try {
        return await readBranchHeads(transport, cwd, `refs/heads/${branch}`, GIT_OPTIONS, calledOff);
      } catch {
        throw new Unverifiable(calledOff.aborted ? 'called_off' : 'origin_unreadable');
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

  /** One request to the repository: ended by its time or by a stop, also when the provider does not look at the signal. */
  private within<T>(calledOff: AbortSignal, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (calledOff.aborted) return Promise.reject(new Unverifiable('called_off'));
    const signal = AbortSignal.any([calledOff, AbortSignal.timeout(this.deps.requestMs ?? REQUEST_MS)]);
    return new Promise((resolve, reject) => {
      const end = (): void => reject(calledOff.aborted ? new Unverifiable('called_off') : new Error('timeout'));
      // Before the request listens: why it ended is said here.
      signal.addEventListener('abort', end, { once: true });
      request(signal).then(resolve, reject).finally(() => signal.removeEventListener('abort', end));
    });
  }

  /** A request that only reads, tried again after a failure of a moment. */
  private async read<T>(calledOff: AbortSignal, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    try {
      return await this.retrying(calledOff, () => this.within(calledOff, request), (err) => !(err instanceof Unverifiable) && isPassing(err));
    } catch (err) {
      if (err instanceof Unverifiable) throw err;
      throw new Unverifiable(isPassing(err) ? 'pr_unreachable' : `pr_lookup_refused: ${(err as GitProviderHttpError).status}`);
    }
  }

  /**
   * The repository is asked itself whether the branch is where the work is: `origin` can be another one than the
   * registered, and a PR there would be of other work, however the remote's URL is written.
   */
  private async pullRequest(run: RunRef, snapshot: WorkflowRunSnapshot, branch: PushedBranch, calledOff: AbortSignal): Promise<PushVerdict> {
    const { target } = snapshot;
    const asked = target.repository;
    if (!asked?.owner || !asked.repoName) return { type: 'pr_not_checked' };
    const repository = this.deps.projectRepo.findRepositoryById(asked.id);
    if (!repository || !isRepositoryOfStart(asked, repository)) throw new Unverifiable('repository_changed');
    // The PR of a run with a batch lists its sub-threads; the hub writes it, or hands it to the agent that has to.
    const batch = snapshot.batch
      ? readBatchPullRequest(this.deps.db, run, snapshot, this.deps.taskRepo, repository, this.repositoriesOf(run))
      : null;
    const find = (signal: AbortSignal) => findOwnPullRequest(this.deps.gitProvider, repository, branch.name, { signal });
    const head = (signal: AbortSignal) => this.deps.gitProvider.getBranchHeadSha(repository, branch.name, { signal });
    const defaultBranch = (signal: AbortSignal) => this.deps.gitProvider.getDefaultBranch(repository, { signal });
    const elsewhere = new Unverifiable('pushed_elsewhere');
    if (!this.deps.gitProvider.hasCredential(repository)) {
      // A public repository answers without a key; whatever else comes of it says nothing.
      const seen = await this.within(calledOff, find).catch(() => null);
      if (!seen) return { type: 'keyless_no_pr', ...(batch && { content: batch }) };
      const there = await this.settledHead(calledOff, () => this.within(calledOff, head), branch.head).catch((err: unknown) => {
        if (calledOff.aborted) throw err;
        return undefined;
      });
      if (there === undefined) return { type: 'pr_not_checked' };
      if (there !== branch.head) throw elsewhere;
      return this.withPullRequest(seen, target.branches.target, () => this.within(calledOff, defaultBranch));
    }
    const there = await this.settledHead(calledOff, () => this.read(calledOff, head), branch.head);
    if (there !== branch.head) {
      // No branch is also what a key that may not see the repository is answered: then the reading of it says so.
      if (there === null) await this.read(calledOff, defaultBranch);
      throw elsewhere;
    }
    const params = {
      head: branch.name,
      base: target.branches.target === '' ? undefined : target.branches.target,
      ...(batch ?? this.contentOf(run, target, repository)),
    };
    const { pr, created } = await findOrCreatePullRequest(
      () => this.read(calledOff, find),
      // Read before, and by itself, so that only the reading is tried again: the creation is asked once.
      async (made) => this.open(repository, { ...made, base: made.base ?? await this.read(calledOff, defaultBranch) }, find, calledOff),
      params,
    );
    if (!created && batch) await this.rewrite(repository, pr, batch.body, calledOff);
    // Also one that was not there before: someone may have opened it while the hub was about to (`open`).
    return this.withPullRequest(pr, target.branches.target, () => this.read(calledOff, defaultBranch));
  }

  private repositoriesOf(run: RunRef): ProjectRepository[] {
    return this.deps.projectRepo.findById(this.deps.taskRepo.findByRun(run)!.projectId!)!.repositories;
  }

  /** The title and body of the PR of a run without a batch. */
  private contentOf(run: RunRef, { task }: RunTarget, repository: ProjectRepositoryWithToken): { title: string; body: string } {
    if (!task.external) return pullRequestContent(run.taskId, task);
    const from = this.fireIssueOf(run) ?? this.deps.taskRepo.findThreadTask(run.taskId)!;
    return outsidePullRequestContent(run.taskId, issueNumberIn(from, repository, this.repositoriesOf(run)));
  }

  /** The issue the run was started for by an automation, which keeps it on the fire and not on the thread. */
  private fireIssueOf(run: RunRef): { source: string; sourceRef: string } | null {
    const fire = this.deps.db.prepare(`
      SELECT f.input_json ->> '$.issue.url' AS url, f.input_json ->> '$.issue.source.provider' AS provider
      FROM automation_fires f JOIN runs r ON r.start_request_id = f.start_request_id WHERE r.id = ?
    `).get(run.runId) as { url: string | null; provider: string | null } | undefined;
    return fire?.url && fire.provider ? { source: fire.provider, sourceRef: fire.url } : null;
  }

  /** What the service says the branch is at, read again a while as long as it is not yet what was just pushed. */
  private async settledHead(calledOff: AbortSignal, read: () => Promise<string | null>, pushed: string): Promise<string | null> {
    const delays = this.deps.retryDelaysMs ?? RETRY_DELAYS_MS;
    for (let tried = 0; ; tried += 1) {
      const there = await read();
      if (there === pushed || tried >= delays.length) return there;
      await pause(delays[tried], calledOff);
      if (calledOff.aborted) throw new Unverifiable('called_off');
    }
  }

  /**
   * A run that went on from another lists what is in now on the PR the first one opened, where its body is still as the
   * hub wrote it. The PR is there either way, so a failure is only told to the log.
   */
  private async rewrite(repository: ProjectRepositoryWithToken, pr: RemotePullRequest, body: string, calledOff: AbortSignal): Promise<void> {
    if (pr.body === null || pr.body === body || !isAsTheHubWroteIt(pr.body)) return;
    try {
      await this.within(calledOff, (signal) => this.deps.gitProvider.updatePullRequestBody(repository, pr.number, body, { signal }));
    } catch (err) {
      const why = err instanceof GitProviderHttpError ? err.status : 'no answer';
      this.deps.warn(`[steps] the body of pull request ${pr.number} was not brought up to date: ${why}`);
    }
  }

  private verified(pr: RemotePullRequest, otherBase?: PrOtherBase): PushVerdict {
    const prUrl = pullRequestUrl(pr.htmlUrl);
    if (!prUrl) throw new Unverifiable('pr_url_missing');
    return { type: 'verified', prUrl, ...(otherBase && { otherBase }) };
  }

  /**
   * A pull request that was there already is used as it is: its target is not changed and no second one is made. Where
   * that is not the branch the run was shown (`target`; empty: the default branch), the run says so.
   */
  private async withPullRequest(pr: RemotePullRequest, target: string, defaultBranch: () => Promise<string>): Promise<PushVerdict> {
    const shown = target !== '' ? target : await defaultBranch().catch(() => {
      this.deps.warn(`[steps] the default branch could not be read: pull request ${pr.number}'s target was not compared`);
      return '';
    });
    const other = shown !== '' && pr.baseBranch !== '' && pr.baseBranch !== shown;
    return this.verified(pr, other ? { number: pr.number, base: pr.baseBranch, shown } : undefined);
  }

  /**
   * Asked once in a check: one that did not answer may still have made it, so it is looked for and never asked for again.
   */
  private async open(
    repository: ProjectRepositoryWithToken, params: CreatePullRequestParams,
    find: (signal: AbortSignal) => Promise<RemotePullRequest | null>, calledOff: AbortSignal,
  ): Promise<RemotePullRequest> {
    try {
      return await this.within(calledOff, (signal) => this.deps.gitProvider.createPullRequest(repository, params, { signal }));
    } catch (err) {
      if (err instanceof Unverifiable) throw err;
      // Opened after all, or meanwhile by the agent or by a person.
      const opened = await this.read(calledOff, find).catch(() => null);
      if (opened) return opened;
      if (isPassing(err)) throw new Unverifiable('pr_unreachable');
      // A branch to open it into that is gone is named: a person can bring it back, or open the PR by hand.
      const base = params.base!;
      const gone = await this.read(calledOff, (signal) => this.deps.gitProvider.getBranchHeadSha(repository, base, { signal }))
        .then((head) => head === null, () => false);
      if (gone) throw new Unverifiable(`pr_base_missing: ${base}`);
      const { status } = err as GitProviderHttpError;
      throw new Unverifiable(`${status === 422 ? 'pr_create_invalid' : 'pr_create_refused'}: ${status}`);
    }
  }
}
