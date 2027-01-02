import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { LocalTransport } from '../servers/transport/LocalTransport';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { toHostProfile } from '../../shared/os/hostProfile';
import { MAX_COMMAND_TIMEOUT_MS } from '../../shared/exec/commandSpec';
import { RemoteWorktreeService } from './RemoteWorktreeService';
import { WorktreeServiceFactory } from './WorktreeServiceFactory';
import { runGit } from './runGit';
import { bringToBase } from './leftoverBranch';
import { TaskCleanupService, type TaskCleanupDeps } from '../tasks/TaskCleanupService';
import type { Task } from '../tasks/Task';
import { UNGUARDED_FOLDERS } from '../tasks/testing/unguardedFolders';

/**
 * Worktree create / remove against the real git of the machine the test runs on (Git for Windows on the Windows CI runner),
 * through LocalTransport: the path every `local` server takes. The repository sits in a directory with a space and Japanese
 * characters, which the old shell-safe pattern refused.
 */
const hostEnv = resolveCurrentHostEnv();
const profile = toHostProfile(hostEnv.platform, hostEnv.arch);
const transport = new LocalTransport({ bin: 'tmux', baseArgs: [] } as never, 'http://hub', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), profile);
const svc = new WorktreeServiceFactory().create(transport);
const NONE = { path: null, branch: null };

let root: string;
let repo: string;
/** The home `~` means in the `~` tests: a folder of the test, so the real home is never touched. */
let fakeHome: string;
let homeTransport: LocalTransport;
let homeSvc: ReturnType<WorktreeServiceFactory['create']>;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf-8' }).trim();
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
}

beforeAll(() => {
  // realpath: a macOS temp folder / a Windows short (8.3) name would otherwise differ from what git prints.
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'azito-worktree-')));
  repo = join(root, 'my repo 日本語');
  initRepo(repo);
  fakeHome = join(root, 'home');
  mkdirSync(fakeHome);
  homeTransport = new LocalTransport({ bin: 'tmux', baseArgs: [] } as never, 'http://hub', { ...hostEnv, homeDir: fakeHome }, TaskTempFiles.fromHostEnv(hostEnv), profile);
  homeSvc = new WorktreeServiceFactory().create(homeTransport);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('RemoteWorktreeService over LocalTransport with a real git', () => {
  it('is the same service for a local server as for a remote one', () => {
    expect(svc).toBeInstanceOf(RemoteWorktreeService);
  });

  it('creates and removes a worktree in a directory with a space and Japanese characters', async () => {
    const created = await svc.create(repo, 1, 'slug', 'main', undefined, NONE);
    expect(created).toEqual({ path: join(repo, '.worktrees', 'g2-1'), branch: 'task/g2-1-slug', madeBranch: true });
    expect(existsSync(join(created.path, 'a.txt'))).toBe(true);
    expect(await svc.exists(created.path)).toBe(true);
    expect(await svc.getBranch(created.path)).toBe('task/g2-1-slug');
    expect((await svc.list(repo)).map((e) => e.path)).toContain(created.path);

    await svc.remove(repo, created.path);
    expect(existsSync(created.path)).toBe(false);
    expect(await svc.exists(created.path)).toBe(false);
    expect((await svc.list(repo)).map((e) => e.path)).not.toContain(created.path);
  });

  it('recreates a worktree whose directory is left over from an earlier run (stale)', async () => {
    const first = await svc.create(repo, 2, 'again', 'main', undefined, NONE);
    writeFileSync(join(first.path, 'dirty.txt'), 'left over\n');
    const second = await svc.create(repo, 2, 'again', 'main', undefined, { path: first.path, branch: first.branch });
    expect(second.path).toBe(first.path);
    expect(existsSync(join(second.path, 'dirty.txt'))).toBe(false);
    await svc.remove(repo, second.path);
  });

  it('uses an existing branch when a branch name is given, and recovers when it is registered in a stale worktree', async () => {
    git(repo, 'branch', 'feature/existing');
    const first = await svc.create(repo, 3, 'x', 'main', 'feature/existing', NONE);
    expect(first.branch).toBe('feature/existing');
    // the directory is deleted behind git's back: the branch is still "used by" the vanished worktree
    rmSync(first.path, { recursive: true, force: true });
    const second = await svc.create(repo, 4, 'x', 'main', 'feature/existing', NONE);
    expect(second.branch).toBe('feature/existing');
    expect(await svc.getBranch(second.path)).toBe('feature/existing');
    await svc.remove(repo, second.path);
  });

  it('reports a name-status diff of a worktree against its base', async () => {
    const created = await svc.create(repo, 5, 'diff', 'main', undefined, NONE);
    writeFileSync(join(created.path, 'b.txt'), 'two\n');
    // only the new file: the checkout of a.txt may differ in line endings on Windows (core.autocrlf)
    git(created.path, 'add', 'b.txt');
    git(created.path, 'commit', '-q', '-m', 'second');
    expect(JSON.parse((await svc.getDiff(created.path, 'main')) ?? 'null')).toEqual([{ status: 'A', file: 'b.txt' }]);
    await svc.remove(repo, created.path);
  });

  it('fails when the working directory is not a repository, instead of reporting success', async () => {
    const notRepo = join(root, 'not a repo');
    mkdirSync(notRepo);
    await expect(svc.create(notRepo, 6, 'x', 'main', undefined, NONE)).rejects.toThrow(/git rev-parse failed/);
  });

  it('resolves a ~ working directory against the host home (cwd and -C), for create and remove', async () => {
    const homeRepo = mkdtempSync(join(fakeHome, 'repo-'));
    initRepo(homeRepo);
    const tilde = `~/${basename(homeRepo)}`;
    const created = await homeSvc.create(tilde, 8, 'home', 'main', undefined, NONE);
    expect(realpathSync.native(created.path)).toBe(realpathSync.native(join(homeRepo, '.worktrees', 'g2-8')));
    expect(await homeSvc.getBranch(`${tilde}/.worktrees/g2-8`)).toBe('task/g2-8-home');
    expect((await runGit(homeTransport, undefined, ['-C', tilde, 'rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()).toBe('main');
    await homeSvc.remove(tilde, `${tilde}/.worktrees/g2-8`);
    expect(existsSync(join(homeRepo, '.worktrees', 'g2-8'))).toBe(false);
  });

  it.skipIf(process.platform !== 'win32')('resolves a ~\\ working directory on Windows', async () => {
    const homeRepo = mkdtempSync(join(fakeHome, 'repo-'));
    initRepo(homeRepo);
    const created = await homeSvc.create(`~\\${basename(homeRepo)}`, 9, 'home', 'main', undefined, NONE);
    expect(existsSync(created.path)).toBe(true);
    await homeSvc.remove(`~\\${basename(homeRepo)}`, created.path);
    expect(existsSync(created.path)).toBe(false);
  });

  // Windows normalises `..` before the file system sees it, so a junction followed by `..` is lexical there.
  it.skipIf(process.platform === 'win32')('follows a symbolic link before `..`: the worktree is made beside the real directory, not beside the link', async () => {
    const base = join(root, 'symlink-case');
    const real = join(base, 'b', 'repo');
    initRepo(real);
    mkdirSync(join(base, 'b', 'sub'), { recursive: true });
    mkdirSync(join(base, 'a', 'repo', '.worktrees', 'g2-1'), { recursive: true });
    writeFileSync(join(base, 'a', 'repo', '.worktrees', 'g2-1', 'keep.txt'), 'must survive');
    symlinkSync(join(base, 'b', 'sub'), join(base, 'a', 'link'));
    // built by concatenation: path.join would remove the `..` lexically, which is the very thing under test
    const viaLink = `${join(base, 'a', 'link')}/../repo`;

    const created = await svc.create(viaLink, 1, 'sym', 'main', undefined, NONE);
    expect(created.path).toBe(join(real, '.worktrees', 'g2-1'));
    expect(existsSync(join(created.path, 'a.txt'))).toBe(true);
    // the directory at the lexical location was not touched by the stale-worktree recovery
    expect(existsSync(join(base, 'a', 'repo', '.worktrees', 'g2-1', 'keep.txt'))).toBe(true);

    await svc.remove(viaLink, `${viaLink}/.worktrees/g2-1`);
    expect(existsSync(created.path)).toBe(false);
    expect(existsSync(join(base, 'a', 'repo', '.worktrees', 'g2-1', 'keep.txt'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('removes with the value create() returned, in a structure with a symbolic link before `..`', async () => {
    const base = join(root, 'symlink-remove');
    const real = join(base, 'b', 'repo');
    initRepo(real);
    mkdirSync(join(base, 'b', 'sub'), { recursive: true });
    mkdirSync(join(base, 'a'), { recursive: true });
    symlinkSync(join(base, 'b', 'sub'), join(base, 'a', 'link'));
    const viaLink = `${join(base, 'a', 'link')}/../repo`;

    const created = await svc.create(viaLink, 2, 'rm', 'main', undefined, NONE);
    expect(existsSync(created.path)).toBe(true);
    await svc.remove(viaLink, created.path);
    expect(existsSync(created.path)).toBe(false);
    expect((await svc.list(real)).map((e) => e.path)).not.toContain(created.path);

    // the stored path in the other spelling (through the link) is the same directory and is removed too
    const again = await svc.create(viaLink, 3, 'rm', 'main', undefined, NONE);
    await svc.remove(viaLink, `${viaLink}/.worktrees/g2-3`);
    expect(existsSync(again.path)).toBe(false);
  });

  it('leaves an unrelated directory alone when the worktree path no longer exists (prune only)', async () => {
    const created = await svc.create(repo, 20, 'gone', 'main', undefined, NONE);
    rmSync(created.path, { recursive: true, force: true });
    await svc.remove(repo, created.path);
    expect((await svc.list(repo)).map((e) => e.path)).not.toContain(created.path);
    expect(existsSync(repo)).toBe(true);
  });

  it("moves a migrated task's folder aside, instead of removing it, when it holds uncommitted changes", async () => {
    const legacy = join(repo, '.worktrees', 'task-30');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/30-old', legacy, 'main');
    writeFileSync(join(legacy, 'unsaved.txt'), 'work of the older version');
    const made = await svc.create(repo, 30, 'again', 'main', undefined, { path: legacy, branch: 'task/30-old' });
    expect(made.path).toBe(realpathSync.native(legacy));
    expect(existsSync(join(made.path, 'unsaved.txt'))).toBe(false);
    expect(readFileSync(join(made.keptAside!, 'unsaved.txt'), 'utf8')).toBe('work of the older version');
  });

  it('makes a clean migrated folder again in place', async () => {
    const legacy = join(repo, '.worktrees', 'task-31');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/31-old', legacy, 'main');
    const made = await svc.create(repo, 31, 'again', 'main', undefined, { path: legacy, branch: 'task/31-old' });
    expect(made.keptAside).toBeUndefined();
    expect(existsSync(made.path)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('cleanup of a task removes the worktree create() returned, with a symbolic link before `..`', async () => {
    const base = join(root, 'symlink-cleanup');
    const real = join(base, 'b', 'repo');
    initRepo(real);
    mkdirSync(join(base, 'b', 'sub'), { recursive: true });
    mkdirSync(join(base, 'a'), { recursive: true });
    symlinkSync(join(base, 'b', 'sub'), join(base, 'a', 'link'));
    const viaLink = `${join(base, 'a', 'link')}/../repo`;
    const created = await svc.create(viaLink, 4, 'cl', 'main', undefined, NONE);

    const warn = vi.fn();
    const cleanup = new TaskCleanupService({
      serverRepo: { findByName: () => ({ name: 's', type: 'agent', hostProfile: profile }) },
      worktreeServiceFactory: new WorktreeServiceFactory(),
      transportFactory: { getTransport: () => transport, hostProfileFor: () => profile },
      projectServerRepo: { find: () => ({ workingDirectory: viaLink }), findByProject: () => [] },
      projectRepo: { findById: () => ({ id: 1 }) },
      logRepo: { findByTask: () => [] },
      taskRepo: { stepsHold: () => null },
      folders: UNGUARDED_FOLDERS,
    } as unknown as TaskCleanupDeps);
    await cleanup.cleanup({ id: 4, projectId: 1, serverName: 's', worktreePath: created.path, workingDirectory: viaLink } as unknown as Task, { warn });
    expect(warn).not.toHaveBeenCalled();
    expect(existsSync(created.path)).toBe(false);
  });
});

describe('a branch with no commit of its own, brought up to its base', () => {
  it('is not moved when it moved after it was looked at', async () => {
    const own = join(root, 'moving');
    initRepo(own);
    git(own, 'branch', 'left');
    git(own, 'commit', '-q', '--allow-empty', '-m', 'on main');
    const elsewhere = git(own, 'commit-tree', 'HEAD^{tree}', '-p', 'left', '-m', 'made meanwhile');
    // The branch gets a commit between the look and the move.
    const moving = Object.assign(Object.create(transport) as LocalTransport, {
      run: async (...args: Parameters<LocalTransport['run']>) => {
        const result = await transport.run(...args);
        if (JSON.stringify(args[0]).includes('rev-list')) git(own, 'update-ref', 'refs/heads/left', elsewhere);
        return result;
      },
    });

    await expect(bringToBase(moving, own, 'left', 'main')).rejects.toThrow('branch_moved');

    expect(git(own, 'rev-parse', 'left')).toBe(elsewhere);
  });
});

describe('a branch named by someone, with a real git', () => {
  let origin: string;
  let clone: string;

  beforeAll(() => {
    origin = join(root, 'names-origin');
    initRepo(origin);
    git(origin, 'branch', 'only-origin');
    clone = join(root, 'names-clone');
    git(root, 'clone', '-q', origin, clone);
    git(clone, 'tag', 'only-tag');
    git(clone, 'branch', 'both');
    git(clone, 'tag', 'both');
  });

  const headOf = (path: string): string => git(path, 'symbolic-ref', 'HEAD');

  it('makes a new branch when only a tag has the name', async () => {
    const made = await svc.create(clone, 101, 'slug', 'main', 'only-tag', NONE);
    expect(headOf(made.path)).toBe('refs/heads/only-tag');
  });

  it('takes the branch when a branch and a tag have the name', async () => {
    const made = await svc.create(clone, 102, 'slug', 'main', 'both', NONE);
    expect(headOf(made.path)).toBe('refs/heads/both');
  });

  it('makes the local branch from origin when only origin has it', async () => {
    const made = await svc.create(clone, 103, 'slug', 'main', 'only-origin', NONE);
    expect(headOf(made.path)).toBe('refs/heads/only-origin');
    expect(git(made.path, 'rev-parse', '--abbrev-ref', 'only-origin@{upstream}')).toBe('origin/only-origin');
  });

  it.each(['HEAD', 'origin/main'])('refuses %s as a work branch and makes nothing', async (name) => {
    await expect(svc.create(clone, 104, 'slug', 'main', name, NONE)).rejects.toThrow('not a');
    expect(existsSync(join(clone, '.worktrees', 'g2-104'))).toBe(false);
  });

  it('refuses a commit ID as a work branch', async () => {
    const commit = git(clone, 'rev-parse', '--short=10', 'HEAD');
    await expect(svc.create(clone, 105, 'slug', 'main', commit, NONE)).rejects.toThrow('is a commit, not a branch name');
  });

  it('starts from the base branch, not from a tag of the same name', async () => {
    git(clone, 'checkout', '-q', '-b', 'base');
    git(clone, 'commit', '-q', '--allow-empty', '-m', 'on base');
    const tip = git(clone, 'rev-parse', 'HEAD');
    git(clone, 'tag', 'base', 'main');
    git(clone, 'checkout', '-q', 'main');
    const made = await svc.create(clone, 106, 'slug', 'base', undefined, NONE);
    expect(git(made.path, 'rev-parse', 'HEAD')).toBe(tip);
  });

  it('refuses a base that nothing has', async () => {
    await expect(svc.create(clone, 107, 'slug', 'no-such-base', undefined, NONE)).rejects.toThrow('There is no branch no-such-base');
  });

  it('takes origin/x as a base', async () => {
    const made = await svc.create(clone, 108, 'slug', 'origin/only-origin', undefined, NONE);
    expect(git(made.path, 'rev-parse', 'HEAD')).toBe(git(clone, 'rev-parse', 'refs/remotes/origin/only-origin'));
  });
});

describe('a new worktree that is not on the branch asked for, with a real git', () => {
  /** A repository whose `post-checkout` hook leaves every new worktree elsewhere, with something in it. */
  function hooked(name: string, hook: string): string {
    const dir = join(root, name);
    initRepo(dir);
    git(dir, 'branch', 'other');
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'secret.env\n');
    writeFileSync(join(dir, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\n${hook}\n`, { mode: 0o755 });
    return dir;
  }

  it('keeps one that holds ignored files, and says where it is', async () => {
    const dir = hooked('off-branch-ignored', 'git symbolic-ref HEAD refs/heads/other\necho key > secret.env');
    const path = join(dir, '.worktrees', 'g2-120');

    await expect(svc.create(dir, 120, 'slug', 'main', undefined, NONE)).rejects.toThrow(`left at ${path}`);

    expect(readFileSync(join(path, 'secret.env'), 'utf8').trim()).toBe('key');
  });

  it('keeps one that holds a commit of no branch', async () => {
    const dir = hooked('off-branch-detached',
      'git update-ref --no-deref HEAD HEAD\ngit -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q --allow-empty -m kept');
    const path = join(dir, '.worktrees', 'g2-121');

    await expect(svc.create(dir, 121, 'slug', 'main', undefined, NONE)).rejects.toThrow(`left at ${path}`);

    expect(git(path, 'log', '-1', '--format=%s')).toBe('kept');
  });

  it('removes one that holds nothing', async () => {
    const dir = hooked('off-branch-clean', 'git symbolic-ref HEAD refs/heads/other');

    await expect(svc.create(dir, 122, 'slug', 'main', undefined, NONE)).rejects.toThrow('is not on branch');

    expect(existsSync(join(dir, '.worktrees', 'g2-122'))).toBe(false);
  });
});

describe('the base of a new branch, however it is written, with a real git', () => {
  let clone: string;
  let next = 200;
  const tips: Record<string, string> = {};

  beforeAll(() => {
    const origin = join(root, 'base-origin');
    initRepo(origin);
    const other = join(root, 'base-upstream');
    initRepo(other);
    const commitOn = (dir: string, branch: string): string => {
      git(dir, 'checkout', '-q', '-B', branch);
      git(dir, 'commit', '-q', '--allow-empty', '-m', `${dir} ${branch}`);
      const tip = git(dir, 'rev-parse', 'HEAD');
      git(dir, 'checkout', '-q', 'main');
      return tip;
    };
    tips.upstream = commitOn(other, 'dev');
    clone = join(root, 'base-clone');
    git(root, 'clone', '-q', origin, clone);
    git(clone, 'remote', 'add', 'upstream', other);
    git(clone, 'fetch', '-q', 'upstream');
    tips.both = commitOn(clone, 'both');
    git(clone, 'tag', 'both', 'main');
    tips.tagged = commitOn(clone, 'tagged-only');
    git(clone, 'tag', 'v1', tips.tagged);
    git(clone, 'branch', '-q', '-D', 'tagged-only');
    tips.headsNamed = commitOn(clone, 'heads/feature');
    tips.feature = commitOn(clone, 'feature');
  });

  const startOf = async (base: string): Promise<string> => {
    const made = await svc.create(clone, next += 1, 'slug', base, undefined, NONE);
    return git(made.path, 'rev-parse', 'HEAD');
  };

  it('reads a branch of another remote', async () => {
    expect(await startOf('upstream/dev')).toBe(tips.upstream);
  });

  it('reads heads/<branch> as the branch, which a tag of the same name does not replace', async () => {
    expect(await startOf('heads/both')).toBe(tips.both);
    expect(await startOf('both')).toBe(tips.both);
  });

  it('reads a branch really named heads/<name> as written, and takes heads/ off only when there is none', async () => {
    expect(await startOf('heads/feature')).toBe(tips.headsNamed);
    expect(await startOf('feature')).toBe(tips.feature);
    expect(await startOf('heads/both')).toBe(tips.both);
  });

  it('reads tags/<name> written by hand as the tag', async () => {
    expect(await startOf('tags/v1')).toBe(tips.tagged);
  });

  it('reads a tag where no branch has the name', async () => {
    expect(await startOf('v1')).toBe(tips.tagged);
  });

  it('reads a commit ID, short or whole', async () => {
    expect(await startOf(tips.tagged.slice(0, 9))).toBe(tips.tagged);
    expect(await startOf(tips.tagged)).toBe(tips.tagged);
  });

  it('reads HEAD as the integration branch did', async () => {
    expect(await startOf('HEAD')).toBe(git(clone, 'rev-parse', 'HEAD'));
  });

  it('refuses the name of a branch of another remote as a work branch, and makes nothing', async () => {
    await expect(svc.create(clone, 290, 'slug', 'main', 'upstream/dev', NONE)).rejects.toThrow('not a work branch name');
    expect(existsSync(join(clone, '.worktrees', 'g2-290'))).toBe(false);
    expect(git(clone, 'branch', '--list', 'upstream/dev')).toBe('');
  });
});

describe('the removal of a worktree that may hold much', () => {
  it('gives git the longest a command may take, not the usual 15 seconds', async () => {
    const made = join(root, 'long-removal');
    initRepo(made);
    const { path } = await svc.create(made, 5, 'slow', 'main', undefined, NONE);
    const timeouts: number[] = [];
    const watched = Object.assign(Object.create(transport) as LocalTransport, {
      run: (...args: Parameters<LocalTransport['run']>) => {
        const [spec] = args;
        if (spec.args[0] === 'worktree' && spec.args[1] === 'remove') timeouts.push(spec.timeoutMs);
        return transport.run(...args);
      },
    });

    await expect(new WorktreeServiceFactory().create(watched).removeIfClean(made, path, false)).resolves.toBeNull();

    expect(timeouts).toEqual([MAX_COMMAND_TIMEOUT_MS]);
  });
});
