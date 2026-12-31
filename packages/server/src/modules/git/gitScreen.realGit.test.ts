import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { LocalTransport } from '../servers/transport/LocalTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { toHostProfile } from '../../shared/os/hostProfile';
import { mapAppError } from '../../app/mapAppError';
import { GitDiffService } from './GitDiffService';
import gitRoutes from './routes';

/** What the screens of a thread read of a working tree, with a real git. */
const hostEnv = resolveCurrentHostEnv();
const profile = toHostProfile(hostEnv.platform, hostEnv.arch);
const transport = new LocalTransport({ bin: 'tmux', baseArgs: [] } as never, 'http://hub', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), profile);
const factory = { getTransport: () => transport, hostProfileFor: () => profile } as unknown as TransportFactory;
const server = { name: 'local', type: 'local' } as unknown as ServerConfig;
const service = new GitDiffService(factory);

let root: string;
let oldGlobal: string | undefined;
let made = 0;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}
const write = (dir: string, name: string, text: string) => writeFileSync(join(dir, name), text);

/** A repository on `work`, one commit after `main`. */
function makeRepo(): string {
  const repo = join(root, `repo${++made}`);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  write(repo, 'a.txt', 'one\n');
  write(repo, 'gone.txt', 'old\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
  git(repo, 'checkout', '-q', '-b', 'work');
  write(repo, 'a.txt', 'two\n');
  git(repo, 'commit', '-q', '-am', 'second');
  return repo;
}

function addSubmodule(repo: string): string {
  const source = makeRepo();
  git(repo, 'submodule', 'add', '-q', source, 'lib');
  git(repo, 'commit', '-q', '-m', 'add lib');
  return join(repo, 'lib');
}

const baseDiff = (dir: string) => service.getDiff(server, dir, 'main', undefined, { scope: 'base', includeUncommitted: true, untracked: true });
const listed = (result: { files: { file: string; status: string; group?: string }[] }) =>
  result.files.map((f) => `${f.status} ${f.file}${f.group === 'untracked' ? ' ?' : ''}`).sort();

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'azito-gitscreen-')));
  oldGlobal = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = join(root, 'global.gitconfig');
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
});

afterAll(() => {
  if (oldGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = oldGlobal;
  rmSync(root, { recursive: true, force: true });
});

describe('a working tree that was removed and left its folder', () => {
  it('is not read as the repository around it', async () => {
    const repo = makeRepo();
    const tree = join(repo, '.worktrees', 'w1');
    git(repo, 'worktree', 'add', '-q', '-b', 'side', tree);
    git(repo, 'worktree', 'remove', '--force', tree);
    mkdirSync(join(tree, 'node_modules'), { recursive: true });

    await expect(service.getDiff(server, tree, '', undefined, { scope: 'uncommitted', worktree: true })).rejects.toMatchObject({ code: 'worktree_unverified' });
    await expect(service.getCommits(server, tree, 'main', { worktree: true })).rejects.toMatchObject({ code: 'worktree_unverified' });
    await expect(service.getDiff(server, join(repo, '.worktrees', 'never'), '', undefined, { scope: 'uncommitted', worktree: true }))
      .rejects.toMatchObject({ code: 'worktree_gone' });

    const app = Fastify();
    app.setErrorHandler((error, _request, reply) => { const mapped = mapAppError(error)!; return reply.status(mapped.status).send(mapped.body); });
    await app.register(gitRoutes, { serverRepo: { findByName: () => server } as unknown as IServerRepository, transportFactory: factory });
    const answer = await app.inject({ url: `/api/servers/local/git/diff?scope=uncommitted&worktree=1&path=${encodeURIComponent(tree)}` });
    await app.close();
    expect([answer.statusCode, answer.json().code]).toEqual([409, 'worktree_unverified']);
  });

  it('a folder under the repository is still read when it is not said to be a working tree', async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'sub'));
    await expect(service.getCommits(server, join(repo, 'sub'), 'main')).resolves.toHaveLength(1);
  });
});

describe('the files git does not track yet', () => {
  it('leaves a task worktree under a nested working folder out of diff, counts and tree state', async () => {
    const repo = makeRepo();
    const workingFolder = join(repo, 'project');
    mkdirSync(workingFolder);
    const worktree = join(workingFolder, '.worktrees', 'g2-712');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/712', worktree);

    const diff = await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' });
    expect(diff).toMatchObject({ files: [], truncated: false });
    await expect(service.countChanges(server, repo)).resolves.toBe(0);
    expect(Object.keys((await service.getTreeState(server, repo)).files)).toContain('project/.worktrees/g2-712');
  });

  it('keeps user files beside a registered task worktree in the diff, count, and tree listing', async () => {
    const repo = makeRepo();
    const worktrees = join(repo, '.worktrees');
    const registered = join(worktrees, 'g2-714');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/714', registered);
    write(worktrees, 'note.txt', 'a user file beside the worktree\n');
    mkdirSync(join(worktrees, 'sub'));
    write(join(worktrees, 'sub'), 'user.txt', 'a user file below sub\n');
    mkdirSync(join(worktrees, 'g2-999'));
    write(join(worktrees, 'g2-999'), 'lookalike.txt', 'not a registered task worktree\n');
    write(registered, 'private-to-worktree.txt', 'belongs to the registered worktree\n');

    const diff = await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' });
    expect(listed(diff)).toEqual([
      'A .worktrees/g2-999/lookalike.txt ?',
      'A .worktrees/note.txt ?',
      'A .worktrees/sub/user.txt ?',
    ]);
    await expect(service.countChanges(server, repo)).resolves.toBe(1);
    const state = (await service.getTreeState(server, repo)).files;
    expect(Object.keys(state)).toEqual(expect.arrayContaining([
      '.worktrees/g2-714',
      '.worktrees/g2-999/lookalike.txt',
      '.worktrees/note.txt',
      '.worktrees/sub/user.txt',
    ]));
    expect(Object.keys(state)).toContain('.worktrees/g2-714/private-to-worktree.txt');
  }, 30_000);

  it('keeps leftover files visible when a registered task worktree is prunable', async () => {
    const repo = makeRepo();
    const worktrees = join(repo, '.worktrees');
    const registered = join(worktrees, 'g2-715');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/715', registered);
    unlinkSync(join(registered, '.git'));
    write(registered, 'leftover.txt', 'left behind after the worktree metadata disappeared\n');

    const entries = listed(await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' }));
    expect(entries).toEqual([
      'A .worktrees/g2-715/a.txt ?',
      'A .worktrees/g2-715/gone.txt ?',
      'A .worktrees/g2-715/leftover.txt ?',
    ]);
    await expect(service.countChanges(server, repo)).resolves.toBe(1);
  }, 30_000);

  it('keeps user files beside a task worktree under the requested nested working folder', async () => {
    const repo = makeRepo();
    const workingFolder = join(repo, 'project');
    mkdirSync(workingFolder);
    const worktrees = join(workingFolder, '.worktrees');
    const registered = join(worktrees, 'g2-123');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/123', registered);
    write(worktrees, 'note.txt', 'user file beside the task worktree\n');

    expect(listed(await service.getDiff(server, workingFolder, '', undefined, { scope: 'uncommitted' })))
      .toEqual(['A project/.worktrees/note.txt ?']);
    await expect(service.countChanges(server, workingFolder)).resolves.toBe(1);
    await expect(service.getStat(server, workingFolder, null, { worktree: false })).resolves.toMatchObject({
      problem: null, branch: 'work', files: 1, additions: 0, deletions: 0, untracked: 1,
    });
  }, 30_000);

  it('keeps changes visible when the requested repository is itself a task worktree', async () => {
    const repo = makeRepo();
    const worktree = join(repo, '.worktrees', 'g2-713');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/713', worktree);
    write(worktree, 'changed.txt', 'change inside the requested worktree\n');

    const diff = await service.getDiff(server, worktree, '', undefined, { scope: 'uncommitted' });
    expect(listed(diff)).toContain('A changed.txt ?');
    await expect(service.countChanges(server, worktree)).resolves.toBe(1);
    expect(Object.keys((await service.getTreeState(server, worktree)).files)).toEqual(['changed.txt']);
  });

  it('shows a nested repository folder as one untracked entry without a truncation notice', async () => {
    const repo = makeRepo();
    const nested = join(repo, 'vendor', 'independent');
    mkdirSync(nested, { recursive: true });
    git(nested, 'init', '-q', '-b', 'main');
    write(nested, 'one.txt', 'one\n');
    git(nested, 'add', '.');
    git(nested, 'commit', '-q', '-m', 'nested');

    const diff = await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' });
    expect(listed(diff)).toEqual(['A vendor/independent/ ?']);
    expect(diff.truncated).toBe(false);
    await expect(service.countChanges(server, repo)).resolves.toBe(1);
  });

  it('still shows a tracked file named .worktrees', async () => {
    const repo = makeRepo();
    write(repo, '.worktrees', 'tracked\n');
    git(repo, 'add', '.worktrees');
    git(repo, 'commit', '-q', '-m', 'track worktrees name');
    write(repo, '.worktrees', 'changed\n');

    expect(listed(await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' }))).toEqual(['M .worktrees']);
    await expect(service.countChanges(server, repo)).resolves.toBe(1);
  });

  it('are in the diff against a base when asked, beside a removal of the same path', async () => {
    const repo = makeRepo();
    write(repo, 'new.txt', 'n\n');
    git(repo, 'rm', '-q', 'gone.txt');
    git(repo, 'commit', '-q', '-m', 'drop');
    write(repo, 'gone.txt', 'again\n');
    git(repo, 'rm', '-q', '--cached', 'a.txt');

    expect(listed(await baseDiff(repo))).toEqual(['A a.txt ?', 'A gone.txt ?', 'A new.txt ?', 'D a.txt', 'D gone.txt']);
    // Unasked, the diff against a base is as it was.
    const plain = await service.getDiff(server, repo, 'main', undefined, { scope: 'base', includeUncommitted: true });
    expect(listed(plain)).toEqual(['D a.txt', 'D gone.txt']);
  });

  it('are found from a folder under the top of the repository', async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'sub'));
    write(join(repo, 'sub'), 'new.txt', 'n\n');
    const result = await service.getDiff(server, join(repo, 'sub'), '', undefined, { scope: 'uncommitted' });
    expect(listed(result)).toEqual(['A sub/new.txt ?']);
    expect(result.truncated).toBe(false);
  });
});

describe('changes inside a submodule', () => {
  it.each([['a tracked file', 'a.txt'], ['only a new file', 'new.txt']])('of %s are shown and counted', async (_name, file) => {
    const repo = makeRepo();
    const lib = addSubmodule(repo);
    write(lib, file, 'changed\n');
    expect(listed(await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' }))).toEqual(['M lib']);
    await expect(service.countChanges(server, repo)).resolves.toBe(1);
  });

  it('are not counted as none when they cannot be looked at', async () => {
    const repo = makeRepo();
    const lib = addSubmodule(repo);
    git(lib, 'config', 'core.repositoryformatversion', '99');
    await expect(service.countChanges(server, repo)).resolves.toBeNull();
  });
});

describe('settings that change what git prints', () => {
  it.each([
    'diff.noprefix=true', 'diff.mnemonicPrefix=true', 'diff.srcPrefix=x/', 'diff.renames=copies', 'diff.orderFile=missing-order-file',
    'color.ui=always', 'color.diff=always', 'status.showUntrackedFiles=no', 'i18n.logOutputEncoding=UTF-16',
  ])('%s hides nothing', async (setting) => {
    const repo = makeRepo();
    const [key, value] = setting.split('=');
    git(repo, 'config', key, value);
    write(repo, 'a.txt', 'three\n');
    write(repo, 'copy.txt', 'old\n');
    git(repo, 'add', 'copy.txt');
    write(repo, 'gone.txt', 'old\nmore\n');
    write(repo, 'new.txt', 'n\n');

    expect(listed(await baseDiff(repo))).toEqual(['A copy.txt', 'A new.txt ?', 'M a.txt', 'M gone.txt']);
    expect((await service.getCommits(server, repo, 'main')).map((c) => c.subject)).toEqual(['second']);
    await expect(service.countChanges(server, repo)).resolves.toBe(4);
  });

  it('log.showRoot=false does not empty the first commit', async () => {
    const repo = makeRepo();
    git(repo, 'config', 'log.showRoot', 'false');
    const first = git(repo, 'rev-parse', 'main');
    expect(listed(await service.getDiff(server, repo, '', first, { scope: 'commit' }))).toEqual(['A a.txt', 'A gone.txt']);
  });
});

describe('every way these screens read', () => {
  it('starts no program the repository or a submodule configures', async () => {
    const repo = makeRepo();
    const lib = addSubmodule(repo);
    for (const dir of [repo, lib]) {
      write(dir, '.gitattributes', '*.txt filter=spy\n');
      // Leaves a file beside the folder when it runs.
      git(dir, 'config', 'filter.spy.clean', `tee ${JSON.stringify(join(root, 'ran').replace(/\\/g, '/'))}`);
      git(dir, 'config', 'diff.external', `tee ${JSON.stringify(join(root, 'ran').replace(/\\/g, '/'))}`);
      write(dir, 'a.txt', 'spy\n');
      write(dir, 'new.txt', 'n\n');
    }
    rmSync(join(root, 'ran'), { force: true });

    await baseDiff(repo);
    await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted', worktree: true });
    await service.getDiff(server, repo, '', git(repo, 'rev-parse', 'HEAD'), { scope: 'commit' });
    await service.getCommits(server, repo, 'main', { worktree: true });
    await service.countChanges(server, repo);

    expect(existsSync(join(root, 'ran'))).toBe(false);
  });
});

describe('a folder whose name holds an emoji', () => {
  it('is read as itself, not as the folder of the name without it, and keeps its file and branch names', async () => {
    const plain = makeRepo();
    const dressed = join(root, `\u{1F4C1}repo${made}`);
    git(root, 'clone', '-q', plain, dressed);
    git(dressed, 'checkout', '-q', '-b', 'feature/\u{1F680}');
    write(plain, 'new.txt', 'of the other folder\n');
    // The name the emoji-less path would reach.
    const other = join(root, `repo${made}`);
    mkdirSync(other, { recursive: true });
    write(other, 'new.txt', 'of the other folder\n');
    write(dressed, 'new.txt', 'of this folder \u{1F600}\n');
    write(dressed, '\u{1F4C4}a.txt', 'x\n');
    git(dressed, 'add', '\u{1F4C4}a.txt');

    const result = await service.getDiff(server, dressed, '', undefined, { scope: 'uncommitted' });
    expect(result.headBranch).toBe('feature/\u{1F680}');
    expect(result.files.map((f) => f.file).sort()).toEqual(['new.txt', '\u{1F4C4}a.txt']);
    expect(result.files.find((f) => f.file === 'new.txt')!.hunks[0].lines[0].content).toBe('of this folder \u{1F600}');
  });
});

describe('a place beside the working folder that is under the top of its repository', () => {
  const read = (dir: string) => service.getCommits(server, dir, 'main', { worktree: true });
  const reason = (dir: string) => read(dir).then(() => 'read', (error: { code?: string }) => error.code);

  /** A repository with a tracked folder `sub` and a working tree under it. */
  function withTree(name = 'w1') {
    const repo = makeRepo();
    mkdirSync(join(repo, 'sub'));
    write(join(repo, 'sub'), 'kept.txt', 'k\n');
    git(repo, 'add', 'sub');
    git(repo, 'commit', '-q', '-m', 'sub');
    const tree = join(repo, '.worktrees', name);
    git(repo, 'worktree', 'add', '-q', '-b', `side${made}`, tree);
    return { repo, tree };
  }

  it('is read when it is a folder of another working tree, or of the repository itself', async () => {
    const { repo, tree } = withTree();
    await expect(reason(join(tree, 'sub'))).resolves.toBe('read');
    await expect(reason(join(repo, 'sub'))).resolves.toBe('read');
  });

  it('is gone when git still lists it as a working tree and it is one no longer', async () => {
    const { tree } = withTree();
    rmSync(tree, { recursive: true, force: true });
    mkdirSync(tree);
    await expect(reason(tree)).resolves.toBe('worktree_gone');
  });

  it.each(process.platform === 'win32' ? ['w1', 'w[1]'] : ['w1', 'w[1]', 'w*'])('cannot be said to be either when nothing under %s is tracked', async (name) => {
    const { repo, tree } = withTree(name);
    git(repo, 'worktree', 'remove', '--force', tree);
    mkdirSync(join(tree, 'node_modules'), { recursive: true });
    // A tracked file that the name would match as a pattern.
    if (name !== 'w1') {
      mkdirSync(join(repo, '.worktrees', 'w1'), { recursive: true });
      write(join(repo, '.worktrees', 'w1'), 'tracked.txt', 't\n');
      git(repo, 'add', '-f', '.worktrees/w1/tracked.txt');
    }
    await expect(reason(tree)).resolves.toBe('worktree_unverified');
  });

  it('cannot be said to be either when only the working tree itself was recorded in the repository', async () => {
    const { repo, tree } = withTree();
    git(repo, 'add', '-f', '.worktrees/w1');
    expect(git(repo, 'ls-files', '-s', '--', '.worktrees/w1')).toMatch(/^160000 /);
    git(repo, 'worktree', 'remove', '--force', tree);
    mkdirSync(tree, { recursive: true });
    await expect(reason(tree)).resolves.toBe('worktree_unverified');
  });

  it('cannot be said to be either when it is a folder just made', async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'fresh'));
    await expect(reason(join(repo, 'fresh'))).resolves.toBe('worktree_unverified');
  });
});

describe('the list of working trees', () => {
  it('can be had without counting, and counts only a few trees at a time', async () => {
    const counting = new Set<string>();
    let most = 0;
    let asked = 0;
    const count = vi.spyOn(GitDiffService.prototype, 'countChanges').mockImplementation(async (_server, dir) => {
      asked += 1;
      counting.add(dir);
      most = Math.max(most, counting.size);
      await new Promise((resolve) => setTimeout(resolve, 5));
      counting.delete(dir);
      return 1;
    });
    const entries = Array.from({ length: 12 }, (_, i) => ({ path: `/repo/.worktrees/t${i}`, branch: 'b', head: 'abc', isMain: false, locked: false }));
    const app = Fastify();
    await app.register(gitRoutes, {
      serverRepo: { findByName: () => server } as unknown as IServerRepository,
      transportFactory: factory,
      taskRepo: { findById: () => null } as never,
      projectServerRepo: { find: () => ({ workingDirectory: '/repo' }) } as never,
      worktreeServiceFactory: { create: () => ({ list: async () => entries }) } as never,
    });

    const counted = await app.inject({ url: '/api/servers/local/git/worktrees?project_id=1' });
    expect(counted.json().worktrees.map((w: { changedCount: number }) => w.changedCount)).toEqual(Array(12).fill(1));
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(3);

    asked = 0;
    const uncounted = await app.inject({ url: '/api/servers/local/git/worktrees?project_id=1&counts=0' });
    expect(uncounted.json().worktrees[0]).toMatchObject({ branch: 'b', changedCount: null });
    expect(asked).toBe(0);
    await app.close();
    count.mockRestore();
  });
});
