import type { BatchItemReason, BatchMergeCheck } from '@azito/shared';
import { hostPathFor } from '@azito/shared';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { CommandTimeoutError, type CommandResult } from '../../../shared/exec/commandSpec';
import { missingGitIdentity, type GitIdentity } from '../../git/ensureGitIdentity';
import { GitMerge } from '../../git/GitMerge';
import { redactGitUrlCredentials } from '../../git/redactGitUrlCredentials';
import type { IServerRepository } from '../../servers/Server';
import type { IServerTransport } from '../../servers/transport/ServerTransport';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import { conflictedBefore } from './applyMerge';
import type { MergePort, MergeResult, MergeSubject } from './MergePort';
import { runPlace, type RunPlace } from './mergePlaces';
import { acceptedFiles, namesInReason } from '../steps/stepFiles';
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
  constructor(reason: BatchMergeCheck, readonly head?: string) {
    super(reason);
  }
}

/** A git may still be at work in the parent's folder. The message is shown with the step: it holds no `; `. */
class Unsettled extends Error {
  constructor(reason: Extract<BatchItemReason, `git_still_running: ${string}` | `processes_unlisted: ${string}`>) {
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
      await this.assertQuiet(parent, 0);
      const from = await this.subCommit(subject.childRunId);
      const head = await this.readyParent(parent, subject.itemId);
      // A person who asks again may have resolved it another way: the merge itself then says.
      if (attempt.kind === 'fix' && !attempt.remergeAsked) await this.assertResolved(parent, attempt, subject.childRunId, from);
      if (await parent.git.isAncestor(from, head)) return { type: 'merged', commit: head, note: 'no_changes' };
      const risk = await parent.git.atRisk(head, from);
      if (risk.length > 0) throw new Check(`would_overwrite: ${namesInReason(risk)}`);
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
      const parent = await this.folder(runPlace(this.deps.db, subject.parentRunId), '');
      // Asked first: nothing is begun beside a git that is at work, also where this item's was never written down.
      await this.assertQuiet(parent, 0);
      // Git was not asked for anything.
      if (into === null || from === null) return { type: 'not_merged' as const };
      await this.assertBranch(parent, '');
      await this.assertNoOperation(parent, '');
      const made = await parent.git.mergeCommit(into, from);
      if (made !== null) return { type: 'merged' as const, commit: made };
      const head = await parent.git.head();
      if (await parent.git.isAncestor(from, head)) return { type: 'merged' as const, commit: head, note: 'by_hand' as const };
      // Where it was before the merge, or where a person has since been shown it is and accepted it.
      if (head !== into && head !== this.knownHead(subject.itemId)) throw new Check(`parent_moved: ${head}`, head);
      await this.assertUnchanged(parent);
      await this.assertNothingLeft(parent, head, from);
      return { type: 'not_merged' as const };
    });
  }

  async parentInOperation(parentRunId: number): Promise<boolean> {
    const place = runPlace(this.deps.db, parentRunId);
    const transport = this.transportOf(place);
    if (place.path === null || await transport.files().stat(place.path) === null) return false;
    return await (await this.folder(place, '')).git.operation() !== null;
  }

  private async checked<T>(work: () => Promise<T>): Promise<T | Extract<MergeResult, { type: 'check' | 'unsettled' }>> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof Unsettled) return { type: 'unsettled', reason: err.message as BatchItemReason };
      if (!(err instanceof Check)) throw err;
      return { type: 'check', reason: err.message as BatchMergeCheck, ...(err.head !== undefined && { head: err.head }) };
    }
  }

  private async assertQuiet({ git, path }: Folder, timeoutMs: number): Promise<void> {
    const processes = await git.waitUntilQuiet(timeoutMs);
    if (processes === 'running') throw new Unsettled(`git_still_running: a git of a merge is still at work in ${path}`);
    if (processes === 'unlisted') {
      throw new Unsettled(`processes_unlisted: the hub cannot list the processes of this machine, so it cannot tell whether a git still works in ${path}. Make "ps" (PowerShell on Windows) work for the hub`);
    }
  }

  private async assertNothingLeft({ git }: Folder, into: string, from: string): Promise<void> {
    const left = await git.untrackedAtRisk(into, from);
    if (left.length > 0) throw new Check(`merge_leftovers: ${namesInReason(left)}`);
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
    if (changed.length > 0) throw new Check(`parent_uncommitted: ${namesInReason(changed)}`);
  }

  /** The commit of the sub-thread that is to be taken in, read once. */
  private async subCommit(childRunId: number): Promise<string> {
    const place = runPlace(this.deps.db, childRunId);
    if (place.status !== 'review') throw new Check('sub_not_done');
    const sub = await this.folder(place, 'sub_');
    await this.assertBranch(sub, 'sub_');
    await this.assertNoOperation(sub, 'sub_');
    // What a push step left out, or a person approved, is in no commit and is not taken in: it does not hold the merge up.
    const accepted = acceptedFiles(this.deps.db, childRunId);
    const uncommitted = (await sub.git.uncommitted())
      .filter((entry) => !(entry.untracked && accepted.has(entry.path))).map((entry) => entry.path);
    if (uncommitted.length > 0) throw new Check(`sub_uncommitted: ${namesInReason(uncommitted)}`);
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

  private async assertResolved(parent: Folder, fix: RunAttempt, childRunId: number, from: string): Promise<void> {
    const conflicted = conflictedBefore(this.items.attempts(fix.itemId), fix);
    const into = conflicted.mergeInto!;
    if (await parent.git.isAncestor(into, from)) return;
    const blocking = await this.blockingUntracked(childRunId, into);
    if (blocking.length > 0) throw new Check(`fix_blocked_by_untracked: ${namesInReason(blocking)}`);
    throw new Check(`fix_without_merge: ${into}`);
  }

  async blockingUntracked(childRunId: number, commit: string): Promise<string[]> {
    try {
      const sub = await this.folder(runPlace(this.deps.db, childRunId), 'sub_');
      return await sub.git.untrackedAtRisk(await sub.git.head(), commit);
    } catch (err) {
      this.deps.warn(`[batch] what lies in the way of run ${childRunId} could not be read: ${redactGitUrlCredentials(err instanceof Error ? err.message : String(err))}`);
      return [];
    }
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
    await this.assertQuiet(parent, this.deps.timeoutMs);
    // Taken back only by what began it, and only when its own git ended with a conflict (exit 1). One that refused (a
    // person's merge is under way: 128) or was cut short may be looking at a person's work.
    if (result?.exitCode === 1) {
      const files = await git.unmerged();
      if (files.length > 0 && await git.mergeHead() === from) return this.takeBack(parent, into, files);
    }
    const made = await git.mergeCommit(into, from);
    if (made !== null) return { type: 'merged', commit: made };
    if (timedOut) throw await this.cutShort(parent, into, from);
    if (result?.exitCode === 0) throw new Check('merge_unexpected');
    await this.assertNoOperation(parent, '');
    if (await git.head() !== into || (await git.trackedChanges()).length > 0) throw new Check('merge_failed');
    await this.assertNothingLeft(parent, into, from);
    throw new Check('merge_refused');
  }

  /** What is to be said of a merge the hub stopped for taking too long. Nothing it left is removed, a lock included. */
  private async cutShort({ git }: Folder, into: string, from: string): Promise<Check> {
    const notes: string[] = [];
    // A git that is killed outright (Windows) leaves its lock. It cannot be told from a lock of a person's git.
    const lock = await git.indexLock();
    if (lock !== null) notes.push(`index_locked: ${lock} is left. You may delete it once no git works in the folder`);
    const operation = await git.operation();
    if (operation !== null && operation !== 'index_locked') notes.push(`operation_in_progress: ${operation}`);
    if (await git.head() !== into) notes.push('parent_moved');
    const changed = await git.trackedChanges();
    if (changed.length > 0) notes.push(`parent_uncommitted: ${namesInReason(changed)}`);
    const left = await git.untrackedAtRisk(into, from);
    if (left.length > 0) notes.push(`merge_leftovers: ${namesInReason(left)}`);
    return new Check(notes.length === 0 ? 'merge_timeout' : `merge_timeout: ${notes.join('. ')}`);
  }

  private async takeBack(parent: Folder, into: string, files: string[]): Promise<MergeResult> {
    try {
      await parent.git.abort();
    } catch (err) {
      this.deps.warn(`[batch] git merge --abort in ${parent.path} failed: ${redactGitUrlCredentials(err instanceof Error ? err.message : String(err))}`);
    }
    // Said apart from the rest: the folder is in the middle of the merge until a person ends it.
    if (await parent.git.mergeHead() !== null) throw new Check(`merge_left_in_progress: git could not take its merge back, which is unfinished in the parent's folder (${namesInReason(files)})`);
    const back = await parent.git.head() === into && await parent.git.operation() === null
      && (await parent.git.trackedChanges()).length === 0;
    if (!back) throw new Check(`abort_failed: ${namesInReason(files)}`);
    return { type: 'conflict', files };
  }
}
