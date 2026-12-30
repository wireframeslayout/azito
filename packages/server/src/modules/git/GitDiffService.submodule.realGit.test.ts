import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalTransport } from '../servers/transport/LocalTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { toHostProfile } from '../../shared/os/hostProfile';
import { GitDiffService } from './GitDiffService';

const hostEnv = resolveCurrentHostEnv();
const transport = new LocalTransport({ bin: 'tmux', baseArgs: [] } as never, 'http://hub', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), toHostProfile(hostEnv.platform, hostEnv.arch));
const factory = { getTransport: () => transport } as unknown as TransportFactory;
const server = { name: 'local', type: 'local' } as unknown as ServerConfig;
let root: string;
let repo: string;
let child: string;
let childPath: string;
let marker: string;
let oldGlobal: string | undefined;
let oldHome: string | undefined;
let oldNoSystem: string | undefined;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' }).trim();
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'azito-submodule-read-'));
  oldGlobal = process.env.GIT_CONFIG_GLOBAL;
  oldHome = process.env.HOME;
  oldNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.HOME = root;
  process.env.GIT_CONFIG_GLOBAL = join(root, 'global.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  repo = join(root, 'parent'); child = join(root, 'child'); marker = join(root, 'launched');
  childPath = join(repo, 'nested', 'child');
  mkdirSync(child); mkdirSync(repo);
  git(child, 'init', '-q', '-b', 'main');
  writeFileSync(join(child, 'tracked.txt'), 'before\n');
  git(child, 'add', '.'); git(child, 'commit', '-q', '-m', 'child base');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', child, 'nested/child');
  git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'parent base');
});

afterAll(() => {
  if (oldGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = oldGlobal;
  if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
  if (oldNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = oldNoSystem;
  rmSync(root, { recursive: true, force: true });
});

/** Git for Windows hides `.git`, and a hidden file cannot be opened to be written over. */
function rewrite(file: string, content: string): void {
  rmSync(file);
  writeFileSync(file, content);
}

describe('dirty submodule diffs with real git', () => {
  const service = new GitDiffService(factory);
  const resetChild = () => {
    git(childPath, 'reset', '--hard', '-q', 'HEAD');
    git(childPath, 'clean', '-fdq');
    git(repo, 'reset', '--hard', '-q', 'HEAD');
    try { git(repo, 'submodule', 'update', '--checkout', '--', 'nested/child'); } catch { /* already at index */ }
  };

  it('shows tracked child edits, and a new file alone, as one dirty subproject change', async () => {
    resetChild();
    writeFileSync(join(childPath, 'new.txt'), 'untracked\n');
    expect((await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' })).files.map((f) => f.file)).toEqual(['nested/child']);
    rmSync(join(childPath, 'new.txt'));
    writeFileSync(join(childPath, 'tracked.txt'), 'after\n');
    const files = (await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' })).files;
    expect(files).toHaveLength(1);
    expect(files[0].file).toBe('nested/child');
    expect(files[0].additions).toBe(1);
    expect(files[0].deletions).toBe(1);
    expect(files[0].hunks[0].lines.map((line) => line.content)).toEqual([
      `Subproject commit ${git(childPath, 'rev-parse', 'HEAD')}`,
      `Subproject commit ${git(childPath, 'rev-parse', 'HEAD')}-dirty`,
    ]);
  });

  it('shows a changed child commit plus tracked child edits in the same one-entry diff', async () => {
    resetChild();
    writeFileSync(join(childPath, 'tracked.txt'), 'base test child update\n');
    git(childPath, 'add', 'tracked.txt'); git(childPath, 'commit', '-q', '-m', 'child update');
    git(repo, 'add', 'nested/child');
    writeFileSync(join(childPath, 'tracked.txt'), 'dirty after commit\n');
    const files = (await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' })).files;
    expect(files).toHaveLength(1);
    expect(files[0].file).toBe('nested/child');
    expect([files[0].additions, files[0].deletions]).toEqual([1, 1]);
    expect(files[0].hunks.flatMap((hunk) => hunk.lines).filter((line) => line.type === 'add').map((line) => line.content)).toEqual([
      `Subproject commit ${git(childPath, 'rev-parse', 'HEAD')}-dirty`,
    ]);
  });

  it('keeps repository-root names when opened from a nested folder', async () => {
    resetChild();
    writeFileSync(join(childPath, 'tracked.txt'), 'nested edit\n');
    const result = await service.getDiff(server, join(repo, 'nested'), '', undefined, { scope: 'uncommitted' });
    expect(result.files.map((file) => file.file)).toEqual(['nested/child']);
  });

  it('uses the comparison tree gitlink hash for a base diff', async () => {
    resetChild();
    const baseHash = git(childPath, 'rev-parse', 'HEAD');
    writeFileSync(join(childPath, 'tracked.txt'), 'committed child update\n');
    git(childPath, 'add', 'tracked.txt'); git(childPath, 'commit', '-q', '-m', 'child update for base test');
    git(repo, 'add', 'nested/child');
    writeFileSync(join(childPath, 'tracked.txt'), 'dirty after child update\n');
    const result = await service.getDiff(server, repo, 'main', undefined, { scope: 'base', includeUncommitted: true });
    expect(result.files).toHaveLength(1);
    expect(result.files[0].hunks.flatMap((hunk) => hunk.lines).find((line) => line.type === 'del')?.content).toBe(`Subproject commit ${baseHash}`);
  });

  it('does not enter a child whose .git file points outside the parent common directory', async () => {
    resetChild();
    const metadata = join(childPath, '.git');
    const saved = readFileSync(metadata, 'utf8');
    const outside = join(root, 'unrelated-repository');
    mkdirSync(outside);
    git(outside, 'init', '-q', '-b', 'main');
    writeFileSync(join(outside, 'tracked.txt'), 'unrelated\n');
    git(outside, 'add', '.'); git(outside, 'commit', '-q', '-m', 'unrelated');
    try {
      rewrite(metadata, `gitdir: ${join(outside, '.git')}\n`);
      writeFileSync(join(childPath, 'tracked.txt'), 'outside pointer edit\n');
      const result = await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' });
      // Git itself says which commit the folder is at; what was changed there is not looked at.
      expect(JSON.stringify(result.files)).not.toContain('-dirty');
    } finally {
      rewrite(metadata, saved);
      git(childPath, 'reset', '--hard', '-q', 'HEAD');
    }
  });

  const shown = async (dir = repo) => {
    const { files, truncated } = await service.getDiff(server, dir, '', undefined, { scope: 'uncommitted' });
    expect(truncated).toBe(false);
    return files.map(({ file, status, group }) => [file, status, group]);
  };

  it('shows a submodule that was removed, deleted or replaced by a file', async () => {
    resetChild();
    git(repo, 'rm', '-q', '-f', 'nested/child');
    expect(await shown()).toEqual([['.gitmodules', 'M', 'staged'], ['nested/child', 'D', 'staged']]);
    git(repo, 'reset', '--hard', '-q', 'HEAD');
    git(repo, 'submodule', 'update', '--init', '--checkout', '--force', '--', 'nested/child');

    git(repo, 'rm', '-q', '--cached', 'nested/child');
    // The folder that is left is a new, untracked one now.
    const unindexed = (await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' })).files;
    expect(unindexed.filter(({ file, status }) => file === 'nested/child' && status === 'D')).toHaveLength(1);
    git(repo, 'reset', '--hard', '-q', 'HEAD');

    rmSync(childPath, { recursive: true, force: true });
    expect(await shown()).toEqual([['nested/child', 'D', 'unstaged']]);
    writeFileSync(childPath, 'now a file\n');
    const replaced = (await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' })).files;
    expect(replaced.flatMap((file) => file.hunks).flatMap((hunk) => hunk.lines).map((line) => line.content)).toContain('now a file');
    rmSync(childPath, { force: true });
    git(repo, 'submodule', 'update', '--init', '--checkout', '--force', '--', 'nested/child');
    expect(await shown()).toEqual([]);
  });

  it('shows a moved submodule with changes inside as one renamed file', async () => {
    resetChild();
    git(repo, 'mv', 'nested/child', 'moved');
    writeFileSync(join(repo, 'moved', 'tracked.txt'), 'edited after the move\n');
    const files = (await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' })).files.filter(({ file }) => file !== '.gitmodules');
    expect(files.map(({ file, status, group }) => [file, status, group])).toEqual([['moved', 'R', 'unstaged']]);
    expect(files[0].hunks[0].lines.at(-1)!.content).toMatch(/-dirty$/);
    git(join(repo, 'moved'), 'reset', '-q', '--hard', 'HEAD');
    git(repo, 'mv', 'moved', 'nested/child');
    git(repo, 'reset', '-q', '--hard', 'HEAD');
  });

  it('says that not all was looked at when the HEAD of a submodule cannot be read', async () => {
    resetChild();
    const head = join(git(childPath, 'rev-parse', '--absolute-git-dir'), 'HEAD');
    const saved = readFileSync(head, 'utf8');
    try {
      writeFileSync(head, 'ref: refs/heads/none\n');
      const result = await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' }).catch((err: Error) => err);
      if (!(result instanceof Error)) expect(result.truncated).toBe(true);
    } finally {
      writeFileSync(head, saved);
    }
  });

  it('does not look into a submodule whose files are kept outside the repository', async () => {
    resetChild();
    const outside = join(root, 'worktree-outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'tracked.txt'), 'other\n');
    git(childPath, 'config', 'core.worktree', outside);
    try {
      const { files } = await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' });
      expect(JSON.stringify(files)).not.toContain('-dirty');
    } finally {
      execFileSync('git', ['config', '--file', join(repo, '.git', 'modules', 'nested', 'child', 'config'), '--unset-all', 'core.worktree']);
      execFileSync('git', ['config', '--file', join(repo, '.git', 'modules', 'nested', 'child', 'config'), 'core.worktree', '../../../../nested/child']);
    }
  });

  it('shows the commit of a repository that .gitmodules does not name', async () => {
    resetChild();
    const embedded = join(repo, 'embedded');
    mkdirSync(embedded);
    git(embedded, 'init', '-q', '-b', 'main');
    git(embedded, 'commit', '-q', '--allow-empty', '-m', 'first');
    git(repo, 'add', 'embedded');
    expect(await shown()).toEqual([['embedded', 'A', 'staged']]);
    git(repo, 'rm', '-q', '-f', '--cached', 'embedded');
    rmSync(embedded, { recursive: true, force: true });
  });

  it('shows a commit checked out in a submodule of the submodule', async () => {
    resetChild();
    git(childPath, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', child, 'inner');
    git(childPath, 'commit', '-q', '-m', 'with inner');
    git(repo, 'add', 'nested/child');
    git(join(childPath, 'inner'), 'commit', '-q', '--allow-empty', '-m', 'inner moved');
    const files = (await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' })).files;
    expect(files.map(({ file }) => file)).toEqual(['nested/child']);
    expect(files[0].hunks[0].lines.at(-1)!.content).toMatch(/-dirty$/);
    git(repo, 'reset', '-q', '--hard', 'HEAD');
    git(repo, 'submodule', 'update', '--checkout', '--force', '--', 'nested/child');
    rmSync(join(childPath, 'inner'), { recursive: true, force: true });
  });

  it('says that not all was looked at when .gitmodules cannot be read, and shows the rest', async () => {
    resetChild();
    writeFileSync(join(repo, 'plain.txt'), 'new\n');
    writeFileSync(join(repo, '.gitmodules'), '[submodule "broken\n');
    const result = await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' }).catch((err: Error) => err);
    // Git itself may refuse to go on with such a file; it must not look like "no changes".
    if (!(result instanceof Error)) expect(result).toMatchObject({ truncated: true });
    rmSync(join(repo, 'plain.txt'));
    git(repo, 'reset', '--hard', '-q', 'HEAD');
  });

  it('keeps the change of the commit in a base diff of a bare repository', async () => {
    resetChild();
    const bare = join(root, 'bare-moved');
    git(repo, 'branch', '-f', 'before');
    writeFileSync(join(childPath, 'tracked.txt'), 'bare update\n');
    git(childPath, 'commit', '-q', '-am', 'child update for bare');
    git(repo, 'commit', '-q', '-am', 'move child');
    execFileSync('git', ['clone', '-q', '--bare', repo, bare], { stdio: 'ignore' });
    const { files } = await service.getDiff(server, bare, 'before', undefined, { scope: 'base', includeUncommitted: true });
    expect(files.map(({ file, status }) => [file, status])).toEqual([['nested/child', 'M']]);
  });

  it('opens a base diff in a bare repository without asking for worktree status', async () => {
    const bare = join(root, 'bare-parent');
    execFileSync('git', ['clone', '--bare', repo, bare], { stdio: 'ignore' });
    const result = await service.getDiff(server, bare, 'main', undefined, { scope: 'base', includeUncommitted: true });
    expect(result.files).toEqual([]);
  });

  it('does not enter a submodule whose path is a symlink outside the repository', async () => {
    resetChild();
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'tracked.txt'), 'outside\n');
    rmSync(childPath, { recursive: true, force: true });
    const linked = childPath;
    symlinkSync(outside, linked, 'junction');
    const diff = await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' });
    expect(diff.files.every((file) => file.file === 'nested/child')).toBe(true);
    rmSync(linked, { recursive: true, force: true });
    git(repo, 'submodule', 'update', '--init', '--checkout', '--force', '--', 'nested/child');
  });

  it.skipIf(process.platform === 'win32')('does not start child filter or fsmonitor programs, and ignores diff.submodule=diff', async () => {
    resetChild();
    const hook = join(root, 'hook.sh');
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nexit 0\n`);
    execFileSync('chmod', ['+x', hook]);
    git(childPath, 'config', 'core.fsmonitor', hook);
    git(childPath, 'config', 'filter.bad.clean', hook);
    git(childPath, 'config', 'filter.bad.smudge', hook);
    git(childPath, 'config', 'filter.bad.required', 'true');
    writeFileSync(join(childPath, '.gitattributes'), '*.txt filter=bad\n');
    writeFileSync(join(childPath, 'tracked.txt'), 'filter test\n');
    git(repo, 'config', 'diff.submodule', 'diff');
    rmSync(marker, { force: true });
    const diff = await service.getDiff(server, repo, '', undefined, { scope: 'uncommitted' });
    expect(diff.files.map((file) => file.file)).toEqual(['nested/child']);
    expect(existsSync(marker)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('suppresses gpg.program for signed commits in both log and show', async () => {
    const hook = join(root, 'gpg-hook.sh');
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    execFileSync('chmod', ['+x', hook]);
    execFileSync('git', ['config', '--global', 'gpg.program', hook]);
    execFileSync('git', ['config', '--global', 'log.showSignature', 'true']);
    const raw = execFileSync('git', ['cat-file', 'commit', 'HEAD'], { cwd: repo, encoding: 'utf8' });
    const signed = raw.replace(/(committer [^\n]+\n)/, '$1gpgsig -----BEGIN PGP SIGNATURE-----\n fake\n -----END PGP SIGNATURE-----\n');
    const hash = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: repo, input: signed, encoding: 'utf8' }).trim();
    execFileSync('git', ['update-ref', 'refs/heads/main', hash], { cwd: repo });
    const baseline = spawnSync('git', ['show', '--no-patch', hash], { cwd: repo, stdio: 'ignore' });
    expect(baseline.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker, { force: true });
    const commits = await service.getCommits(server, repo);
    expect(commits[0].hash).toBe(hash);
    await service.getDiff(server, repo, '', hash, { scope: 'commit' });
    expect(existsSync(marker)).toBe(false);
  });
});
