import { hostPathFor } from '@azito/shared';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { CommandTimeoutError, type CommandResult } from '../../../shared/exec/commandSpec';
import { missingGitIdentity, type GitIdentity } from '../../git/ensureGitIdentity';
import { GitMerge } from '../../git/GitMerge';
import { redactGitUrlCredentials } from '../../git/redactGitUrlCredentials';
import type { IServerRepository } from '../../servers/Server';
import type { IServerTransport } from '../../servers/transport/ServerTransport';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { MergePort, MergeResult, MergeSubject } from './MergePort';
import { runPlace, type RunPlace } from './mergePlaces';
import { SqliteRunItemRepository, type RunAttempt } from './SqliteRunItemRepository';

/** How long one merge may take before its git is stopped. */
export const DEFAULT_MERGE_TIMEOUT_MS = 300_000;

export interface BatchMergeDeps {
  db: SqliteDatabase;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  transportFactory: TransportFactory;
  /** `-c core.hooksPath=<empty folder>`. */
  hooksArgs: readonly string[];
  hubGitIdentity: GitIdentity | null;
  /** How long a merge may run, and how long one that is still running is waited for. */
  timeoutMs: number;
  warn(message: string): void;
}

/** Why a person has to look; the message is the reason: a code, and names of branches, commits and files. */
class Check extends Error {
  constructor(reason: string, readonly head?: string) {
    super(reason);
  }
}

/** A worktree that is there as written down, with git in it. */
interface Folder {
  transport: IServerTransport;
  path: string;
  branch: string;
  git: GitMerge;
}

const MAX_NAMES = 10;
const named = (files: readonly string[]): string => (
  files.length > MAX_NAMES ? `${files.slice(0, MAX_NAMES).join(', ')} (+${files.length - MAX_NAMES})` : files.join(', ')
);

/** Merges a sub-thread's work into the parent's branch with git, on the hub's own machine. */
export class BatchMerge implements MergePort {
  private readonly items: SqliteRunItemRepository;

  constructor(private readonly deps: BatchMergeDeps) {
    this.items = new SqliteRunItemRepository(deps.db);
  }

  merge(subject: MergeSubject): Promise<MergeResult> {
    return this.checked(async () => {
      const attempt = this.items.latestAttempt(subject.itemId)!;
      const parent = await this.folder(runPlace(this.deps.db, subject.parentRunId), '');
      if (!await parent.git.waitUntilQuiet(0)) throw new Check('git_still_running');
      const from = await this.subCommit(subject.childRunId);
      const head = await this.readyParent(parent, subject.itemId);
      // A person who asks again may have resolved it another way: the merge itself then says.
      if (attempt.kind === 'fix' && !attempt.remergeAsked) await this.assertResolved(parent, attempt, from);
      if (await parent.git.isAncestor(from, head)) return { type: 'merged', commit: head, note: 'no_changes' };
      const risk = await parent.git.atRisk(head, from);
      if (risk.length > 0) throw new Check(`would_overwrite: ${named(risk)}`);
      const identity = await missingGitIdentity(parent.transport, parent.path, this.deps.hubGitIdentity);
      if (identity === null) throw new Check('identity_missing');
      // `-c` cuts a key at its first `=`.
      if (parent.branch.includes('=')) throw new Check(`unsupported_branch_name: ${parent.branch}`);
      // Written before git runs, so that a hub that goes away can tell what it did.
      this.items.setMergeRefs(attempt.id, head, from);
      return this.run(parent, identity, head, from);
    });
  }

  inspect(subject: MergeSubject): Promise<MergeResult | { type: 'not_merged' }> {
    return this.checked(async () => {
      const { mergeInto: into, mergeFrom: from } = this.items.latestAttempt(subject.itemId)!;
      // Git was not asked for anything.
      if (into === null || from === null) return { type: 'not_merged' as const };
      const parent = await this.folder(runPlace(this.deps.db, subject.parentRunId), '');
      if (!await parent.git.waitUntilQuiet(this.deps.timeoutMs)) throw new Check('git_still_running');
      await this.assertBranch(parent, '');
      await this.assertNoOperation(parent, '');
      const made = await parent.git.mergeCommit(into, from);
      if (made !== null) return { type: 'merged' as const, commit: made };
      const head = await parent.git.head();
      if (await parent.git.isAncestor(from, head)) return { type: 'merged' as const, commit: head, note: 'by_hand' as const };
      // Where it was before the merge, or where a person has since been shown it is and accepted it.
      if (head !== into && head !== this.knownHead(subject.itemId)) throw new Check(`parent_moved: ${head}`, head);
      await this.assertUnchanged(parent);
      return { type: 'not_merged' as const };
    });
  }

  async parentInOperation(parentRunId: number): Promise<boolean> {
    const place = runPlace(this.deps.db, parentRunId);
    const transport = this.transportOf(place);
    if (place.path === null || await transport.files().stat(place.path) === null) return false;
    return await (await this.folder(place, '')).git.operation() !== null;
  }

  private async checked<T>(work: () => Promise<T>): Promise<T | Extract<MergeResult, { type: 'check' }>> {
    try {
      return await work();
    } catch (err) {
      if (!(err instanceof Check)) throw err;
      return { type: 'check', reason: err.message, ...(err.head !== undefined && { head: err.head }) };
    }
  }

  private transportOf({ serverName }: RunPlace): IServerTransport {
    const server = serverName === null ? null : this.deps.serverRepo.findByName(serverName);
    if (!server) throw new Check('server_unsupported');
    return this.deps.transportFactory.getTransport(server);
  }

  /** `side` is put before the reasons: `sub_` for the sub-thread's folder. */
  private async folder(place: RunPlace, side: '' | 'sub_'): Promise<Folder> {
    const transport = this.transportOf(place);
    const { path, branch } = place;
    if (path === null || branch === null) throw new Check(`${side}worktree_missing`);
    const files = transport.files();
    const real = await files.realpath(path).catch(() => null);
    if (real === null || !hostPathFor(files.platform).samePath(real, path)) throw new Check(`${side}worktree_missing: ${path}`);
    return { transport, path, branch, git: new GitMerge(transport, path, this.deps.hooksArgs) };
  }

  private async assertBranch({ git, branch }: Folder, side: '' | 'sub_'): Promise<void> {
    if (await git.branch() !== branch) throw new Check(`${side}branch_changed: ${branch}`);
  }

  private async assertNoOperation({ git }: Folder, side: '' | 'sub_'): Promise<void> {
    const operation = await git.operation();
    if (operation !== null) throw new Check(`${side}operation_in_progress: ${operation}`);
  }

  private async assertUnchanged({ git }: Folder): Promise<void> {
    const changed = await git.trackedChanges();
    if (changed.length > 0) throw new Check(`parent_uncommitted: ${named(changed)}`);
  }

  /** The commit of the sub-thread that is to be taken in, read once. */
  private async subCommit(childRunId: number): Promise<string> {
    const place = runPlace(this.deps.db, childRunId);
    if (place.status !== 'review') throw new Check('sub_not_done');
    const sub = await this.folder(place, 'sub_');
    await this.assertBranch(sub, 'sub_');
    await this.assertNoOperation(sub, 'sub_');
    const uncommitted = await sub.git.uncommitted();
    if (uncommitted.length > 0) throw new Check(`sub_uncommitted: ${named(uncommitted)}`);
    return sub.git.tip(sub.branch);
  }

  private knownHead(itemId: number): string {
    const row = this.deps.db.prepare(
      'SELECT s.batch_head AS head FROM run_items i JOIN run_steps s ON s.id = i.run_step_id WHERE i.id = ?',
    ).get(itemId) as { head: string | null };
    if (row.head === null) throw new Error(`Item ${itemId}: where the parent's branch was is not written down`);
    return row.head;
  }

  /** The parent as it has to be before a merge; resolves with its head. */
  private async readyParent(parent: Folder, itemId: number): Promise<string> {
    await this.assertBranch(parent, '');
    await this.assertNoOperation(parent, '');
    const head = await parent.git.head();
    if (head !== this.knownHead(itemId)) throw new Check(`parent_moved: ${head}`, head);
    await this.assertUnchanged(parent);
    return head;
  }

  private async assertResolved(parent: Folder, fix: RunAttempt, from: string): Promise<void> {
    const conflicted = this.items.attempts(fix.itemId)[fix.number - 2];
    if (!await parent.git.isAncestor(conflicted.mergeInto!, from)) throw new Check(`fix_without_merge: ${conflicted.mergeInto}`);
  }

  private async run(parent: Folder, identity: Array<{ key: string; value: string }>, into: string, from: string): Promise<MergeResult> {
    const { git } = parent;
    let result: CommandResult | null = null;
    let timedOut = false;
    try {
      result = await git.merge(from, parent.branch, identity, this.deps.timeoutMs);
    } catch (err) {
      timedOut = err instanceof CommandTimeoutError;
      this.deps.warn(`[batch] git merge in ${parent.path} failed: ${redactGitUrlCredentials(err instanceof Error ? err.message : String(err))}`);
    }
    // Nothing is read, and nothing more is done there, while a git of this merge goes on.
    if (!await git.waitUntilQuiet(this.deps.timeoutMs)) throw new Check('git_still_running');
    // Taken back only here, by what began it: a merge found later may be one a person is working on.
    if (result !== null && result.exitCode !== 0) {
      const files = await git.unmerged();
      if (files.length > 0 && await git.mergeHead() === from) return this.takeBack(parent, into, files);
    }
    const made = await git.mergeCommit(into, from);
    if (made !== null) return { type: 'merged', commit: made };
    if (result?.exitCode === 0) throw new Check('merge_unexpected');
    const untouched = await git.head() === into && await git.operation() === null && (await git.trackedChanges()).length === 0;
    if (!untouched) throw new Check('merge_failed');
    throw new Check(timedOut ? 'merge_timeout' : 'merge_refused');
  }

  private async takeBack(parent: Folder, into: string, files: string[]): Promise<MergeResult> {
    await parent.git.abort();
    const back = await parent.git.head() === into && await parent.git.operation() === null
      && (await parent.git.trackedChanges()).length === 0;
    if (!back) throw new Check(`abort_failed: ${named(files)}`);
    return { type: 'conflict', files };
  }
}
