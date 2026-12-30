import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { LocalTransport } from '../servers/transport/LocalTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { toHostProfile } from '../../shared/os/hostProfile';
import { CommandOutputLimitError, type CommandSpec } from '../../shared/exec/commandSpec';
import { GitDiffService } from './GitDiffService';

/** `getStat` against a real git on the machine the test runs on. */
const hostEnv = resolveCurrentHostEnv();
const transport = new LocalTransport({ bin: 'tmux', baseArgs: [] } as never, 'http://hub', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), toHostProfile(hostEnv.platform, hostEnv.arch));
const server = { name: 'local', type: 'local' } as unknown as ServerConfig;
const service = new GitDiffService({ getTransport: () => transport } as unknown as TransportFactory);
const isWindows = process.platform === 'win32';
const stat = (path: string, base: string | null, worktree = false) => service.getStat(server, path, base, { worktree });

const IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
let root: string;
let repo: string;

const git = (...args: string[]): string => execFileSync('git', [...IDENTITY, ...args], { cwd: repo, encoding: 'utf-8' }).trim();
const write = (name: string, content: string | Buffer): void => writeFileSync(join(repo, name), content);
const commit = (message: string): void => { git('add', '-A'); git('commit', '-q', '-m', message); };

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'azito-stat-')));
  repo = join(root, 'my repo 日本語');
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  write('a.txt', 'one\ntwo\n');
  write('gone.txt', 'x\ny\n');
  write('before.txt', 'a long enough line to be found again\n'.repeat(5));
  commit('first');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('getStat with a real git', () => {
  it('counts committed, staged, unstaged, untracked, deleted, renamed and binary files against the merge-base', async () => {
    git('checkout', '-q', '-b', 'feature/x');
    write('committed.txt', 'c\n');
    commit('second');
    // main moves on: what it added is not this branch's change.
    git('checkout', '-q', 'main');
    write('only-main.txt', 'm\n');
    commit('third');
    git('checkout', '-q', 'feature/x');

    write('a.txt', 'one\ntwo\nthree\n');
    write('staged.txt', 's1\ns2\n');
    git('add', 'staged.txt');
    rmSync(join(repo, 'gone.txt'));
    git('mv', 'before.txt', 'after.txt');
    write('image.bin', Buffer.from([0, 1, 2, 0, 3]));
    git('add', 'image.bin');
    write('untracked.txt', 'u\nu\nu\n');

    expect(await stat(repo, 'main')).toEqual({
      problem: null, branch: 'feature/x',
      // committed, a, staged, gone, after, image.bin, untracked
      files: 7, additions: 4, deletions: 2, untracked: 1,
    });
  });

  it('counts only what is not committed without a base', async () => {
    git('checkout', '-q', '-b', 'feature/x');
    write('committed.txt', 'c\n');
    commit('second');
    write('a.txt', 'one\n');

    expect(await stat(repo, null)).toMatchObject({ files: 1, additions: 0, deletions: 1, untracked: 0 });
  });

  it.skipIf(isWindows)('counts names with a newline or a tab once each', async () => {
    write('with\nnewline', 'x\n');
    write('with\ttab', 'x\n');
    git('add', '-A');
    write('untracked\nname', 'x\n');

    expect(await stat(repo, null)).toMatchObject({ files: 3, additions: 2, untracked: 1 });
  });

  it('says a base branch that is not there is missing, and reads a detached HEAD as no branch', async () => {
    expect(await stat(repo, 'release/nowhere')).toEqual({ problem: 'base_missing' });
    git('checkout', '-q', '--detach');
    expect(await stat(repo, 'main')).toMatchObject({ problem: null, branch: null, files: 0 });
  });

  it('throws, rather than answering a count, in a repository with no commit yet', async () => {
    const unborn = join(root, 'unborn');
    mkdirSync(unborn);
    execFileSync('git', ['init', '-q'], { cwd: unborn });
    await expect(stat(unborn, null)).rejects.toThrow('git diff failed');
  });

  it('tells a folder that is not there from one that is not a repository', async () => {
    expect(await stat(join(root, 'nowhere'), null)).toEqual({ problem: 'gone' });
    const plain = join(root, 'plain');
    mkdirSync(plain);
    expect(await stat(plain, null)).toEqual({ problem: 'not_git' });
  });

  it('does not count a worktree inside the repository as a new file', async () => {
    git('worktree', 'add', '-q', '-b', 'inner', join(repo, '.worktrees', 'g2-1'));
    expect(await stat(repo, null)).toMatchObject({ files: 0, untracked: 0 });
  });

  it('does not rewrite the index, and does not count a file only its time of which changed', async () => {
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(repo, 'a.txt'), later, later);
    const index = join(repo, '.git', 'index');
    const before = { bytes: readFileSync(index), mtime: statSync(index).mtimeMs };

    expect(await stat(repo, 'main')).toMatchObject({ files: 0 });
    expect(await stat(repo, null)).toMatchObject({ files: 0 });
    expect(statSync(index).mtimeMs).toBe(before.mtime);
    expect(readFileSync(index).equals(before.bytes)).toBe(true);
  });

  it('does not count a binary file only its time of which changed, and counts one that was changed', async () => {
    write('same.bin', Buffer.from([0, 1, 2]));
    write('committed.bin', Buffer.from([0, 3, 4]));
    commit('binaries');
    git('checkout', '-q', '-b', 'feature/x');
    write('committed.bin', Buffer.from([0, 5, 6]));
    commit('changed');
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(repo, 'same.bin'), later, later);
    utimesSync(join(repo, 'committed.bin'), later, later);

    expect(await stat(repo, 'main')).toMatchObject({ files: 1 });
    expect(await stat(repo, null)).toMatchObject({ files: 0 });
    write('same.bin', Buffer.from([0, 9]));
    expect(await stat(repo, 'main')).toMatchObject({ files: 2 });
    expect(await stat(repo, null)).toMatchObject({ files: 1 });
  });

  it('counts binary changes in a subfolder of a repository set to relative diffs', async () => {
    mkdirSync(join(repo, 'sub'));
    write('sub/in.bin', Buffer.from([0, 1]));
    commit('binary');
    write('sub/in.bin', Buffer.from([0, 2]));
    git('config', 'diff.relative', 'true');

    expect(await stat(join(repo, 'sub'), null)).toMatchObject({ files: 1 });
  });

  it('counts a file in a merge conflict once', async () => {
    git('checkout', '-q', '-b', 'other');
    write('a.txt', 'theirs\n');
    commit('theirs');
    git('checkout', '-q', 'main');
    write('a.txt', 'ours\n');
    commit('ours');
    expect(() => git('merge', 'other')).toThrow();

    expect(await stat(repo, null)).toMatchObject({ problem: null, files: 1, untracked: 0 });
  });

  it('does not make a commit made while it counts fail', async () => {
    for (let i = 0; i < 5; i++) {
      write('a.txt', `round ${i}\n`);
      git('add', '-A');
      const counting = stat(repo, 'main');
      await promisify(execFile)('git', [...IDENTITY, 'commit', '-q', '-m', `round ${i}`], { cwd: repo });
      await counting;
    }
    expect(git('status', '--porcelain')).toBe('');
  });

  it.skipIf(isWindows)('does not start the program the repository names as its fsmonitor', async () => {
    const marker = join(root, 'started');
    const hook = join(root, 'fsmonitor.sh');
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(hook, 0o755);
    git('config', 'core.fsmonitor', hook);

    await stat(repo, 'main');
    expect(existsSync(marker)).toBe(false);
  });

  it('throws instead of counting an output that was cut short', async () => {
    for (let i = 0; i < 20; i++) write(`untracked-${i}.txt`, 'u\n');
    const limited = {
      files: () => transport.files(),
      run: (spec: CommandSpec) => transport.run(spec.args.includes('status') ? { ...spec, maxOutputBytes: 40 } : spec),
    };
    const short = new GitDiffService({ getTransport: () => limited } as unknown as TransportFactory);
    await expect(short.getStat(server, repo, null, { worktree: false })).rejects.toBeInstanceOf(CommandOutputLimitError);
  });


  it('counts files with Japanese names, a binary one among them', async () => {
    write('画像.bin', Buffer.from([0, 1, 2]));
    write('文書 メモ.txt', 'い\n');
    commit('日本語');
    git('checkout', '-q', '-b', '作業/変更');
    write('画像.bin', Buffer.from([0, 9]));
    write('文書 メモ.txt', 'い\nろ\n');
    write('新しい.txt', 'は\n');

    expect(await stat(repo, 'main')).toEqual({ problem: null, branch: '作業/変更', files: 3, additions: 1, deletions: 0, untracked: 1 });
  });

  it('says an empty folder left of a worktree is gone, and counts a subfolder a conversation works in', async () => {
    write('a.txt', 'changed\n');
    const left = join(repo, '.worktrees', 'g2-1');
    mkdirSync(left, { recursive: true });

    expect(await stat(left, 'main', true)).toEqual({ problem: 'gone' });
    expect(await stat(left, null, false)).toMatchObject({ problem: null, files: 1 });
    expect(await stat(repo, null, true)).toMatchObject({ problem: null, files: 1 });
  });

  it('counts in a partial clone without fetching what it lacks', async () => {
    write('a.txt', 'the second version\n');
    commit('second');
    git('config', 'uploadpack.allowFilter', 'true');
    const clone = join(root, 'clone');
    execFileSync('git', ['clone', '-q', '--filter=blob:none', pathToFileURL(repo).href, clone]);
    execFileSync('git', ['branch', 'base', 'HEAD~1'], { cwd: clone });
    const objects = (): number => readdirSync(join(clone, '.git', 'objects'), { recursive: true }).length;
    const before = objects();

    await expect(stat(clone, 'base')).rejects.toThrow('git diff failed');
    await expect(service.getDiff(server, clone, 'base', undefined, { scope: 'base', includeUncommitted: false })).rejects.toThrow('git diff failed');
    expect(objects()).toBe(before);
  });
});

/** The filter programs are shell lines, run by `sh` when git runs them. */
describe.skipIf(isWindows)('getStat and the repository\'s filter programs', () => {
  const marker = (): string => join(root, 'started');
  const filter = (): string => `sh -c 'touch "${marker()}"; cat'`;
  /** Registered after the first commit, so only what `getStat` does can start it. */
  const register = (key: 'clean' | 'process', cwd = repo, attributes = join(repo, '.git', 'info', 'attributes')): void => {
    writeFileSync(attributes, '*.txt filter=evil\n');
    execFileSync('git', ['config', `filter.evil.${key}`, filter()], { cwd });
    execFileSync('git', ['config', 'filter.evil.required', 'true'], { cwd });
  };
  const touch = (path: string): void => {
    const later = new Date(Date.now() + 5_000);
    utimesSync(path, later, later);
  };

  it.each(['clean', 'process'] as const)('does not start a %s filter for an edited file, and counts it as it lies', async (key) => {
    register(key);
    write('a.txt', 'one\ntwo\nthree\n');

    expect(await stat(repo, 'main')).toMatchObject({ problem: null, files: 1, additions: 1, deletions: 0 });
    expect(existsSync(marker())).toBe(false);
  });

  it('does not start a filter for a file only its time of which changed', async () => {
    register('clean');
    touch(join(repo, 'a.txt'));

    expect(await stat(repo, null)).toMatchObject({ problem: null, files: 0 });
    expect(existsSync(marker())).toBe(false);
  });

  it('does not start a filter whose name is not UTF-8, and counts nothing', async () => {
    const name = Buffer.from([0x61, 0xff]);
    const line = (before: string, after: string): Buffer => Buffer.concat([Buffer.from(before), name, Buffer.from(after)]);
    appendFileSync(join(repo, '.git', 'config'), line('[filter "', `"]\n\tclean = touch '${marker()}'; cat\n`));
    writeFileSync(join(repo, '.git', 'info', 'attributes'), line('*.txt filter=', '\n'));
    write('a.txt', 'one\ntwo\nthree\n');

    await expect(stat(repo, null)).rejects.toThrow('not valid UTF-8');
    expect(existsSync(marker())).toBe(false);
  });

  it('stops the filters the repository registers when GIT_CONFIG is inherited', async () => {
    register('clean');
    write('a.txt', 'one\ntwo\nthree\n');
    const elsewhere = join(root, 'empty.gitconfig');
    writeFileSync(elsewhere, '');
    vi.stubEnv('GIT_CONFIG', elsewhere);

    try {
      expect(await stat(repo, null)).toMatchObject({ problem: null, files: 1 });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(existsSync(marker())).toBe(false);
  });

  it('does not start a filter configured inside a submodule', async () => {
    const library = join(root, 'library');
    mkdirSync(library);
    execFileSync('git', ['init', '-q'], { cwd: library });
    writeFileSync(join(library, 'in.txt'), 'x\n');
    execFileSync('git', ['add', '.'], { cwd: library });
    execFileSync('git', [...IDENTITY, 'commit', '-q', '-m', 'library'], { cwd: library });
    git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'sub');
    commit('submodule');
    register('clean', join(repo, 'sub'), join(repo, '.git', 'modules', 'sub', 'info', 'attributes'));
    touch(join(repo, 'sub', 'in.txt'));

    expect(await stat(repo, null)).toMatchObject({ problem: null, files: 0 });
    await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' });
    await service.getDiff(server, repo, 'main', undefined, { scope: 'base', includeUncommitted: false });
    await service.getDiff(server, repo, '', git('rev-parse', 'HEAD'), { scope: 'commit' });
    expect(existsSync(marker())).toBe(false);
  });
});
