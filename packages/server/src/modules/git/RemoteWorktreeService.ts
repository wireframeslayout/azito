import type { IWorktreeService, RecordedWorktree, WorktreeInfo, WorktreeEntry, WorktreeRules } from './IWorktreeService';
import { parseTaskResourceName, taskResourceName } from '../../shared/resourceNames';
import type { IServerTransport } from '../servers/transport/ServerTransport';

import { hostPathFor } from '@azito/shared';
import { FileOpsError } from '../../shared/fs/fileOps';
import { MAX_COMMAND_TIMEOUT_MS } from '../../shared/exec/commandSpec';
import { assertSafeBranch, assertNotOptionLike, assertGitPathArg, normalizeBranchRef } from './assertSafeGitArgs';
import { resolveGitPath } from './gitPath';
import { parseWorktreePorcelain } from './parseWorktreePorcelain';
import { bringToBase, leftoverBranch } from './leftoverBranch';
import { keptFor, type KeptReason } from './keptReason';
import { nestedWork } from './nestedWork';
import { seeFolder, waitUntilFree } from './waitUntilFree';
import { commitsOnlyHeadHeld } from './headOnlyCommits';
import { combinedOutput, runGit } from './runGit';
import { takeUpPlannedPlace, type PlannedPlace } from './plannedWorktree';
import { baseBranchRef, namedBranchRef } from './namedBranchRef';

export class RemoteWorktreeService implements IWorktreeService {
  constructor(private transport: IServerTransport) {}

  async list(workingDir: string): Promise<WorktreeEntry[]> {
    const platform = this.transport.files().platform;
    assertGitPathArg(platform, workingDir, 'workingDir');
    const result = await runGit(this.transport, await this.absolute(workingDir), ['worktree', 'list', '--porcelain']);
    if (result.exitCode !== 0) {
      if (combinedOutput(result).includes('not a git repository')) {
        return [];
      }
      throw new Error(`Failed to list worktrees: ${result.stderr || result.stdout}`);
    }
    return parseWorktreePorcelain(result.stdout, platform);
  }

  async create(workingDir: string, taskId: number, taskSlug: string, baseBranch: string, branchName: string | undefined, recorded: RecordedWorktree, rules?: WorktreeRules): Promise<WorktreeInfo> {
    const platform = this.transport.files().platform;
    assertGitPathArg(platform, workingDir, 'workingDir');
    assertSafeBranch(taskSlug, 'taskSlug');
    assertSafeBranch(baseBranch, 'baseBranch');
    assertNotOptionLike(baseBranch, 'baseBranch');
    if (branchName) {
      assertSafeBranch(branchName, 'branchName');
      assertNotOptionLike(branchName, 'branchName');
    }

    const dir = await this.realDirectory(workingDir);
    const branch = branchName ? normalizeBranchRef(branchName) : `task/${taskResourceName(taskId)}-${taskSlug}`;
    const api = hostPathFor(platform);
    const worktreesDir = this.worktreesDir(dir);
    // The task's existing worktree is made again where it is (whatever its name); anything new carries this version's name.
    const own = await this.ownWorktree(worktreesDir, taskId, recorded.path);
    const worktreePath = own ?? api.join(worktreesDir, taskResourceName(taskId));
    assertNotOptionLike(worktreePath, 'worktreePath');

    await this.transport.files().create(worktreesDir, 'directory', { recursive: true });

    let keptAside: string | undefined;
    if (own !== null && parseTaskResourceName(api.basename(own))?.legacy && !(await this.isClean(own))) {
      keptAside = await this.moveAside(dir, own);
    } else if ((await this.transport.files().stat(worktreePath))?.kind === 'directory') {
      // Nothing is removed on the strength of its name alone: another install, or an earlier database, may own it.
      if (own === null) {
        throw new Error(`${worktreePath} already exists and is not recorded as the worktree of task ${taskId}. Nothing was removed: move or delete it, then run the task again`);
      }
      const removed = await runGit(this.transport, dir, ['worktree', 'remove', worktreePath, '--force']);
      if (removed.exitCode !== 0) {
        await runGit(this.transport, dir, ['worktree', 'prune']);
        try { await this.transport.files().remove(worktreePath); } catch {}
      }
    }

    let madeBranch = false;
    if (branchName) {
      const named = await namedBranchRef(this.transport, dir, branch);
      if (named?.where === 'local') {
        const addExisting = ['worktree', 'add', worktreePath, branch];
        const result = await runGit(this.transport, dir, addExisting);
        if (result.exitCode !== 0) {
          const combined = combinedOutput(result);
          if (combined.includes('already used by worktree')) {
            await runGit(this.transport, dir, ['worktree', 'prune']);
            const retry = await runGit(this.transport, dir, addExisting);
            if (retry.exitCode !== 0) {
              if (rules?.exclusive) throw new Error(`branch_in_use: branch ${branch} is checked out in another worktree: ${combinedOutput(retry).trim()}`);
              const forceRetry = await runGit(this.transport, dir, ['worktree', 'add', '--force', worktreePath, branch]);
              this.assertWorktreeSuccess(forceRetry);
            }
          } else {
            throw new Error(`git worktree add failed: ${combined}`);
          }
        }
      } else if (named) {
        this.assertWorktreeSuccess(await runGit(this.transport, dir, ['worktree', 'add', '--track', '-b', branch, worktreePath, named.ref]));
      } else {
        await this.addNewBranch(dir, branch, worktreePath, await this.startPoint(dir, baseBranch));
        madeBranch = true;
      }
    } else {
      const start = await this.startPoint(dir, baseBranch);
      if (await this.settleLeftoverBranch(dir, branch, { name: baseBranch, ref: start.ref }, recorded.branch, rules)) {
        this.assertWorktreeSuccess(await runGit(this.transport, dir, ['worktree', 'add', worktreePath, branch]));
      } else {
        await this.addNewBranch(dir, branch, worktreePath, start);
        madeBranch = true;
      }
    }

    const verified = await this.exists(worktreePath);
    if (!verified) {
      throw new Error(`Worktree directory not found after creation: ${worktreePath}`);
    }
    await this.assertOnBranch(dir, worktreePath, branch);

    return { path: worktreePath, branch, madeBranch, ...(keptAside !== undefined ? { keptAside } : {}) };
  }

  /** Where a new branch starts: refused when the base is not a branch here or on `origin`. */
  private async startPoint(dir: string, baseBranch: string): Promise<{ ref: string; track: boolean }> {
    const found = await baseBranchRef(this.transport, dir, baseBranch);
    if (found === null) throw new Error(`There is no branch ${baseBranch} to work from: no branch, tag or commit has that name`);
    // A base asked by its plain name and found on origin only does not become the new branch's upstream.
    return { ref: found.ref, track: found.where !== 'origin' || baseBranch.startsWith('origin/') };
  }

  private async addNewBranch(dir: string, branch: string, worktreePath: string, { ref, track }: { ref: string; track: boolean }): Promise<void> {
    this.assertWorktreeSuccess(await runGit(this.transport, dir, ['worktree', 'add', ...(track ? [] : ['--no-track']), '-b', branch, worktreePath, ref]));
  }

  /** What was just made is recorded as on the branch only if it is; elsewhere it is removed only when nothing would be lost. */
  private async assertOnBranch(dir: string, worktreePath: string, branch: string): Promise<void> {
    const head = await runGit(this.transport, worktreePath, ['symbolic-ref', '--quiet', 'HEAD']);
    if (head.exitCode === 0 && head.stdout.trim() === `refs/heads/${branch}`) return;
    const kept = await this.removeIfClean(dir, worktreePath, false);
    const left = kept === null ? '' : `. It was left at ${worktreePath}: ${kept.reason}`;
    throw new Error(`The new worktree is not on branch ${branch}${left}`);
  }

  async plannedPath(workingDir: string, taskId: number): Promise<string> {
    const api = hostPathFor(this.transport.files().platform);
    return api.join(this.worktreesDir(await this.realDirectory(workingDir)), taskResourceName(taskId));
  }

  async takeUpPlanned(workingDir: string, worktreePath: string, branch: string): Promise<PlannedPlace> {
    const platform = this.transport.files().platform;
    assertGitPathArg(platform, worktreePath, 'worktreePath');
    assertSafeBranch(branch, 'branch');
    const dir = await this.realDirectory(workingDir);
    return takeUpPlannedPlace(this.transport, { dir, path: worktreePath, branch, entries: await this.list(dir) });
  }

  private worktreesDir(realWorkingDir: string): string {
    return hostPathFor(this.transport.files().platform).join(realWorkingDir, '.worktrees');
  }

  /** The recorded worktree, when it is still there under `worktreesDir` with a name of this task; else null. */
  private async ownWorktree(worktreesDir: string, taskId: number, recorded: string | null | undefined): Promise<string | null> {
    if (!recorded) return null;
    const files = this.transport.files();
    const api = hostPathFor(files.platform);
    let actual: string;
    try {
      actual = await files.realpath(recorded);
    } catch (err) {
      if (err instanceof FileOpsError && err.code === 'NOT_FOUND') return null;
      throw err;
    }
    if (parseTaskResourceName(api.basename(actual))?.taskId !== taskId) return null;
    const expected = api.join(worktreesDir, api.basename(actual));
    return api.samePath(actual, expected) ? expected : null;
  }

  /**
   * Whether the folder is a worktree of its own with nothing uncommitted. A folder of the older form is shared with the
   * older version, which may have worked in it after the upgrade.
   */
  private async isClean(worktreePath: string): Promise<boolean> {
    const top = await runGit(this.transport, worktreePath, ['rev-parse', '--show-prefix']);
    if (top.exitCode !== 0 || top.stdout.trim() !== '') return false;
    const status = await runGit(this.transport, worktreePath, ['status', '--porcelain']);
    return status.exitCode === 0 && status.stdout.trim() === '';
  }

  private async moveAside(dir: string, worktreePath: string): Promise<string> {
    const aside = `${worktreePath}.kept-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    const moved = await runGit(this.transport, dir, ['worktree', 'move', worktreePath, aside]);
    if (moved.exitCode !== 0) {
      throw new Error(`${worktreePath} holds uncommitted changes and could not be moved aside (${combinedOutput(moved).trim()}). Nothing was removed: commit or move them, then run the task again`);
    }
    return aside;
  }

  /**
   * An auto-named branch is made anew, so one left from an earlier run is dropped first. One of a workflow run (or met by
   * one) is never dropped: with no commit of its own it is brought up to the base and used (true), with work in it the run
   * is refused. So is one the task did not record that holds work.
   */
  private async settleLeftoverBranch(
    dir: string, branch: string, base: { name: string; ref: string }, recorded: string | null | undefined, rules: WorktreeRules | undefined,
  ): Promise<boolean> {
    const state = await leftoverBranch(this.transport, dir, branch, base.ref);
    if (state === 'absent') return false;
    const kept = rules !== undefined && (rules.exclusive || rules.keptBranches.includes(branch));
    if (state === 'empty' && kept) {
      // A branch in use elsewhere is not moved under whoever works on it.
      const holder = (await this.list(dir)).find((entry) => entry.branch === branch);
      if (holder) throw new Error(`branch_in_use: branch ${branch} is checked out in ${holder.path}`);
      await bringToBase(this.transport, dir, branch, base.ref);
      return true;
    }
    if (state === 'ahead' && (kept || recorded !== branch)) {
      throw new Error(`Branch ${branch} already exists and holds commits that are not in ${base.name}. Nothing was removed: name another branch to work on, or rename or delete it, then run the task again`);
    }
    await runGit(this.transport, dir, ['branch', '-D', branch]);
    return false;
  }

  async exists(worktreePath: string): Promise<boolean> {
    assertGitPathArg(this.transport.files().platform, worktreePath, 'worktreePath');
    try {
      return (await this.transport.files().stat(await this.absolute(worktreePath)))?.kind === 'directory';
    } catch {
      return false;
    }
  }

  async remove(workingDir: string, worktreePath: string): Promise<void> {
    const platform = this.transport.files().platform;
    assertGitPathArg(platform, workingDir, 'workingDir');
    assertGitPathArg(platform, worktreePath, 'worktreePath');
    const dir = await this.realDirectory(workingDir);
    // The target itself is resolved by the host and that path is what git is given (never a prefix joined onto the resolved
    // directory: `link/..` makes the two differ). One that is already gone cannot be resolved; `prune` settles its registration,
    // and nothing is removed on the strength of how the path is spelled.
    let target: string | null = null;
    try {
      target = await this.transport.files().realpath(worktreePath);
    } catch (err) {
      if (!(err instanceof FileOpsError && err.code === 'NOT_FOUND')) throw err;
    }
    if (target !== null) {
      assertGitPathArg(platform, target, 'resolved path');
      // Best-effort: `remove` fails for a worktree git no longer knows, and `prune` then settles the registry.
      await runGit(this.transport, dir, ['worktree', 'remove', target, '--force']);
    }
    await runGit(this.transport, dir, ['worktree', 'prune']);
  }

  async forgetMissing(workingDir: string, worktreePath: string): Promise<'gone' | 'present'> {
    const platform = this.transport.files().platform;
    assertGitPathArg(platform, workingDir, 'workingDir');
    assertGitPathArg(platform, worktreePath, 'worktreePath');
    const dir = await this.realDirectory(workingDir);
    if ((await seeFolder(this.transport.files(), worktreePath)).state !== 'gone') return 'present';
    const api = hostPathFor(platform);
    if ((await this.list(dir)).some((entry) => api.samePath(entry.path, worktreePath))) {
      const removed = await runGit(this.transport, dir, ['worktree', 'remove', worktreePath]);
      if (removed.exitCode !== 0) throw new Error(`git worktree remove failed: ${combinedOutput(removed).trim()}`);
    }
    return 'gone';
  }

  async removeIfClean(workingDir: string, worktreePath: string, branchStays: boolean): Promise<KeptReason | null> {
    const platform = this.transport.files().platform;
    assertGitPathArg(platform, workingDir, 'workingDir');
    assertGitPathArg(platform, worktreePath, 'worktreePath');
    const dir = await this.realDirectory(workingDir);
    const target = await this.transport.files().realpath(worktreePath);
    assertGitPathArg(platform, target, 'resolved path');
    // A commit made on no branch is kept by the worktree alone.
    const head = await runGit(this.transport, target, ['symbolic-ref', '--quiet', 'HEAD']);
    if (head.exitCode !== 0) return keptFor('not_on_branch', 'it is not on a branch');
    const lost = await this.whatRemovalWouldLose(dir, target)
      ?? await commitsOnlyHeadHeld(this.transport, target, branchStays ? head.stdout.trim() : null);
    if (lost !== null) return lost;
    if (platform === 'win32' && !await waitUntilFree(this.transport.files(), target)) return keptFor('in_use', 'a process still has it open');
    // Without `--force`: git refuses what changed since, a locked worktree and one with submodules.
    // Deleting a large ignored folder on a slow disk takes long, and one cut off half way leaves half a folder.
    const removed = await runGit(this.transport, dir, ['worktree', 'remove', target], { timeoutMs: MAX_COMMAND_TIMEOUT_MS });
    if (removed.exitCode === 0) return null;
    const said = combinedOutput(removed).trim();
    return keptFor('git_refused', `git would not remove it: ${said}`, said);
  }

  /**
   * Asked here: `worktree remove` follows the repository's settings, which may leave untracked files unseen, and it
   * removes ignored files with the rest. An ignored folder as a whole (`node_modules/`, `dist/`) is taken to be what can be
   * made again; an ignored file of its own (`.env`) is not.
   */
  private async whatRemovalWouldLose(dir: string, target: string): Promise<KeptReason | null> {
    const status = await runGit(this.transport, target, ['status', '--porcelain', '-z', '--untracked-files=all', '--ignored=matching']);
    if (status.exitCode !== 0) {
      const said = combinedOutput(status).trim();
      return keptFor('changes_unreadable', `its changes could not be read: ${said}`, said);
    }
    const entries = status.stdout.split('\0').filter((entry) => entry !== '');
    if (entries.some((entry) => !entry.startsWith('!! '))) return keptFor('uncommitted_changes', 'it holds changes that are not committed');
    const ignored = entries.find((entry) => !entry.endsWith('/'));
    if (ignored !== undefined) {
      const file = ignored.slice('!! '.length);
      return keptFor('ignored_files', `it holds ignored files that would be lost (${file})`, file);
    }
    const folders = entries.map((entry) => entry.slice('!! '.length));
    const nested = await nestedWork(this.transport.files(), { worktrees: await this.list(dir), target, ignored: folders });
    if (nested !== null) return nested;
    // A file marked `assume-unchanged` (a lower case tag) or `skip-worktree` (`S`) is not looked at by `status`.
    const index = await runGit(this.transport, target, ['ls-files', '-v', '-z']);
    if (index.exitCode !== 0) {
      const said = combinedOutput(index).trim();
      return keptFor('index_unreadable', `its index could not be read: ${said}`, said);
    }
    const unseen = index.stdout.split('\0').find((entry) => /^([a-z]|S) /.test(entry));
    if (unseen === undefined) return null;
    const file = unseen.slice(2);
    return keptFor('unseen_changes', `changes of a file git was told not to look at cannot be seen (${file})`, file);
  }

  async getBranch(worktreePath: string): Promise<string | null> {
    assertGitPathArg(this.transport.files().platform, worktreePath, 'worktreePath');
    try {
      const result = await runGit(this.transport, undefined, ['-C', await this.absolute(worktreePath), 'branch', '--show-current']);
      return result.exitCode === 0 ? result.stdout.trim() || null : null;
    } catch {
      return null;
    }
  }

  async getDiff(worktreePath: string, baseBranch: string): Promise<string | null> {
    assertGitPathArg(this.transport.files().platform, worktreePath, 'worktreePath');
    assertSafeBranch(baseBranch, 'baseBranch');
    assertNotOptionLike(baseBranch, 'baseBranch');
    const worktree = await this.absolute(worktreePath);
    const nameStatus = async (revision: string): Promise<string | null> => {
      const result = await runGit(this.transport, undefined, ['-c', 'core.quotepath=false', '-C', worktree, 'diff', '--name-status', revision]);
      if (result.exitCode !== 0) throw new Error(`git diff failed: ${combinedOutput(result)}`);
      const diff = result.stdout.trim();
      if (!diff) return null;
      const files = diff.split('\n').filter(l => /^[AMDRC]/.test(l)).map(l => {
        const [status, ...rest] = l.split('\t');
        return { status, file: rest.join('\t') };
      });
      return files.length > 0 ? JSON.stringify(files) : null;
    };
    try {
      return await nameStatus(`${baseBranch}...HEAD`);
    } catch {
      try {
        return await nameStatus('HEAD~1');
      } catch {
        return null;
      }
    }
  }

  /**
   * The working directory as the host's file system sees it: `~` expanded and symbolic links followed. A path is never
   * normalised lexically (`link/../repo` is not `./repo` when `link` is a symbolic link), so git's cwd and every child path
   * (`.worktrees/g2-N`) are built from this one value.
   */
  private async realDirectory(workingDir: string): Promise<string> {
    const files = this.transport.files();
    const resolved = await files.realpath(workingDir);
    assertGitPathArg(files.platform, resolved, 'resolved path');
    return resolved;
  }

  /** A path as the target host sees it: a leading `~` resolved against the host's home (see `resolveGitPath`). */
  private absolute(target: string): Promise<string> {
    return resolveGitPath(this.transport, target);
  }

  private assertWorktreeSuccess(result: { exitCode: number; stdout: string; stderr: string }): void {
    if (result.exitCode !== 0) {
      throw new Error(`git worktree add failed: ${combinedOutput(result)}`);
    }
  }
}
