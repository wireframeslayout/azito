import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { LocalTransport } from '../servers/transport/LocalTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { toHostProfile } from '../../shared/os/hostProfile';
import { GitDiffService } from './GitDiffService';
import type { TreeChanges } from './readTreeState';

const hostEnv = resolveCurrentHostEnv();
const transport = new LocalTransport({ bin: 'tmux', baseArgs: [] } as never, 'http://hub', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), toHostProfile(hostEnv.platform, hostEnv.arch));
const server = { name: 'local', type: 'local' } as unknown as ServerConfig;
const service = new GitDiffService({ getTransport: () => transport } as unknown as TransportFactory);

const IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
let root: string;
let repo: string;

const git = (...args: string[]): string => execFileSync('git', [...IDENTITY, ...args], { cwd: repo, encoding: 'utf-8' }).trim();
const write = (name: string, content: string): void => writeFileSync(join(repo, name), content);
const commit = (message: string): void => { git('add', '-A'); git('commit', '-q', '-m', message); };

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'azito-tree-')));
  repo = join(root, 'my repo 日本語');
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  write('a.txt', 'one\n');
  write('b.txt', 'two\n');
  write('.gitignore', 'build/\n.env\n');
  commit('first');
  // What an earlier writing step left uncommitted.
  write('a.txt', 'one\nchanged before\n');
  write('new before.txt', 'n\n');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function after(act: () => void): Promise<TreeChanges | null> {
  const before = await service.getTreeState(server, repo);
  act();
  return service.getTreeChanges(server, repo, before);
}

const filesAfter = async (act: () => void): Promise<string[] | undefined> => (await after(act))?.files;

describe('what a working tree was and what became of it', () => {
  it('finds nothing where nothing was done, nor in ignored files', async () => {
    expect(await after(() => {
      mkdirSync(join(repo, 'build'));
      write('build/out.js', 'x\n');
      write('.env', 'TOKEN=1\n');
    })).toBeNull();
  });

  it.each([
    ['an edit of a tracked file', () => write('b.txt', 'other\n'), ['b.txt']],
    ['an edit of a file that was changed already', () => write('a.txt', 'one\nchanged again\n'), ['a.txt']],
    ['an edit of a file that was new already', () => write('new before.txt', 'm\n'), ['new before.txt']],
    ['a change taken back', () => write('a.txt', 'one\n'), ['a.txt']],
    ['only staging', () => { git('add', 'a.txt'); }, ['a.txt']],
    ['a new file', () => write('new.txt', 'n\n'), ['new.txt']],
    ['a removed file', () => rmSync(join(repo, 'b.txt')), ['b.txt']],
  ])('finds %s', async (_name, act, files) => {
    expect(await filesAfter(act)).toEqual(files);
  });

  it('names what was edited and committed', async () => {
    const changes = await after(() => { write('b.txt', 'committed\n'); git('commit', '-q', '-m', 'second', 'b.txt'); });
    expect(changes!.files).toEqual(['b.txt']);
    expect(changes!.head).toMatchObject({ to: git('rev-parse', 'HEAD') });
    expect(changes!.branch).toBeNull();
  });

  it('finds a switch of the branch with the same files', async () => {
    expect(await after(() => { git('checkout', '-q', '-b', 'other'); })).toEqual({ files: [], untrackedFiles: [], head: null, branch: { from: 'main', to: 'other' } });
  });

  it('reads the same where the settings add to what status prints', async () => {
    git('stash', 'push', '-q', '--', 'a.txt');
    git('config', 'status.showStash', 'true');
    git('config', 'status.branch', 'true');
    git('config', 'status.relativePaths', 'true');
    expect(await filesAfter(() => write('b.txt', 'other\n'))).toEqual(['b.txt']);
  });

  it('takes a name that every object has for a file like any other', async () => {
    expect(await filesAfter(() => write('__proto__', 'one\n'))).toEqual(['__proto__']);
    expect(await filesAfter(() => write('__proto__', 'two\n'))).toEqual(['__proto__']);
  });

  it('works before the first commit', async () => {
    rmSync(join(repo, '.git'), { recursive: true, force: true });
    git('init', '-q', '-b', 'main');
    expect((await service.getTreeState(server, repo)).head).toBeNull();
    expect((await after(() => commit('first')))!.files).toContain('a.txt');
  });

  it('holds names and fingerprints, not what a file says', async () => {
    write('a.txt', 'a-secret-value\n');
    expect(JSON.stringify(await service.getTreeState(server, repo))).not.toContain('a-secret-value');
  });

  // Making a link needs a right that a user of Windows does not have by default.
  it.skipIf(hostEnv.platform === 'win32')('looks at a link itself, not at what it points at', async () => {
    mkdirSync(join(root, 'outside'));
    symlinkSync(join(root, 'outside'), join(repo, 'link'));
    expect(await after(() => { writeFileSync(join(root, 'outside', 'f'), 'x'); })).toBeNull();
    expect(await filesAfter(() => { rmSync(join(repo, 'link')); symlinkSync(join(root, 'gone'), join(repo, 'link')); })).toEqual(['link']);
  });

  it('starts no program of the repository\'s settings', async () => {
    const ran = join(root, 'ran').replaceAll('\\', '/');
    const program = `node -e "require('fs').appendFileSync('${ran}','x')"`;
    write('.gitattributes', '*.txt filter=mine\n');
    git('config', 'filter.mine.clean', program);
    git('config', 'core.fsmonitor', program);
    expect(await filesAfter(() => write('a.txt', 'edited\n'))).toEqual(['a.txt']);
    expect(() => execFileSync('node', ['-e', `require('fs').statSync('${ran}')`], { stdio: 'ignore' })).toThrow();
  });

  // Windows has no execute bit.
  it.skipIf(hostEnv.platform === 'win32')('finds that a new file was made executable', async () => {
    expect(await filesAfter(() => chmodSync(join(repo, 'new before.txt'), 0o755))).toEqual(['new before.txt']);
  });

  it.skipIf(hostEnv.platform === 'win32')('tells a link by what is written in it', async () => {
    writeFileSync(join(root, 'target'), 'x');
    symlinkSync(join(root, 'target'), join(root, 'alias'));
    symlinkSync(join(root, 'target'), join(repo, 'link'));
    // Another text that leads to the same file.
    expect(await filesAfter(() => { rmSync(join(repo, 'link')); symlinkSync(join(root, 'alias'), join(repo, 'link')); })).toEqual(['link']);
  });

  it.each([['--assume-unchanged'], ['--skip-worktree']])('looks at a file marked %s, and at the marks themselves', async (mark) => {
    git('update-index', mark, 'b.txt');
    expect(await after(() => undefined)).toBeNull();
    expect(await filesAfter(() => write('b.txt', 'hidden\n'))).toEqual(['b.txt']);
    expect(await filesAfter(() => { git('update-index', mark.replace('--', '--no-'), 'b.txt'); })).toContain('（assume-unchanged / skip-worktree の印）');
    expect(await filesAfter(() => { git('update-index', mark, 'b.txt'); })).toContain('（assume-unchanged / skip-worktree の印）');
  });

  it('goes on in a sparse checkout where only ignored output was made', async () => {
    mkdirSync(join(repo, 'left'));
    write('left/out.txt', 'x\n');
    commit('second');
    git('sparse-checkout', 'set', '--no-cone', '/*', '!/left/');
    expect(await after(() => { mkdirSync(join(repo, 'build')); write('build/out.js', 'x\n'); })).toBeNull();
  });

  it('tells a large file by its size and times', async () => {
    write('big.bin', '');
    truncateSync(join(repo, 'big.bin'), 65 * 1024 * 1024);
    expect((await service.getTreeState(server, repo)).files['big.bin']).toContain('large 68157440 ');
    expect(await after(() => undefined)).toBeNull();
    expect(await filesAfter(() => utimesSync(join(repo, 'big.bin'), new Date(0), new Date(0)))).toEqual(['big.bin']);
  });

  // Only Linux takes a name that is not UTF-8.
  it.skipIf(hostEnv.platform !== 'linux')('compares a file whose name is not UTF-8, and names it readably', async () => {
    const path = Buffer.concat([Buffer.from(`${repo}/caf`), Buffer.from([0xe9]), Buffer.from('.txt')]);
    writeFileSync(path, 'one\n');
    expect(await after(() => undefined)).toBeNull();
    expect(await filesAfter(() => writeFileSync(path, 'two\n'))).toEqual(['"caf\\351.txt"']);
  });

  describe('repositories inside the working tree', () => {
    /** A repository of one committed file and one ignored folder, at `dir`. */
    function makeInner(dir: string): void {
      mkdirSync(dir, { recursive: true });
      const inner = (...args: string[]) => execFileSync('git', [...IDENTITY, ...args], { cwd: dir, stdio: 'ignore' });
      inner('init', '-q', '-b', 'main');
      writeFileSync(join(dir, '.gitignore'), 'out/\n');
      writeFileSync(join(dir, 'in.txt'), 'one\n');
      inner('add', '-A');
      inner('commit', '-q', '-m', 'inner');
    }
    const addSubmodule = (): void => {
      makeInner(join(root, 'library'));
      git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', join(root, 'library'), 'sub');
      commit('submodule');
    };
    const ignoredOutput = (dir: string): void => { mkdirSync(join(repo, dir, 'out')); write(`${dir}/out/x.js`, 'x\n'); };

    it.each([
      ['a submodule', addSubmodule, 'sub'],
      ['a nested repository', () => makeInner(join(repo, 'nest')), 'nest'],
    ])('looks into %s by the rules of the tree around it', async (_name, make, dir) => {
      make();
      expect(await after(() => ignoredOutput(dir))).toBeNull();
      expect(await filesAfter(() => write(`${dir}/new.txt`, 'n\n'))).toEqual([`${dir}/new.txt`]);
      write(`${dir}/in.txt`, 'changed before\n');
      expect(await filesAfter(() => write(`${dir}/in.txt`, 'changed again\n'))).toEqual([`${dir}/in.txt`]);
      expect(await filesAfter(() => {
        execFileSync('git', [...IDENTITY, 'commit', '-q', '-a', '-m', 'inside'], { cwd: join(repo, dir), stdio: 'ignore' });
      })).toContain(dir);
      expect(await filesAfter(() => rmSync(join(repo, dir, '.git'), { recursive: true, force: true }))).toContain(dir);
    });

    it('finds nothing where a submodule was only checked out', async () => {
      addSubmodule();
      git('submodule', '--quiet', 'deinit', '-f', 'sub');
      expect(await after(() => { git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init', 'sub'); })).toBeNull();
      expect(await filesAfter(() => write('sub/in.txt', 'two\n'))).toContain('sub/in.txt');
    });

    it('finds a submodule as it was checked out, once it is no repository any more', async () => {
      addSubmodule();
      git('submodule', '--quiet', 'deinit', '-f', 'sub');
      git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init', 'sub');
      expect(await filesAfter(() => {
        rmSync(join(repo, 'sub', '.git'), { recursive: true, force: true });
        write('sub/in.txt', 'edited\n');
      })).toEqual(['sub']);
    });

    it('says it cannot compare where one of them cannot be read', async () => {
      makeInner(join(repo, 'nest'));
      writeFileSync(join(repo, 'nest', '.git', 'index'), 'broken');
      await expect(service.getTreeState(server, repo)).rejects.toThrow('git status failed');
    });
  });

  it('gives up when its time for the whole read is over, or when it is called off', async () => {
    const slow = Object.create(transport) as LocalTransport;
    slow.run = async (spec) => { await new Promise((resolve) => setTimeout(resolve, 100)); return transport.run(spec); };
    const limited = new GitDiffService({ getTransport: () => slow } as unknown as TransportFactory, 250);
    await expect(limited.getTreeState(server, repo)).rejects.toThrow(/past its/);

    const before = await service.getTreeState(server, repo);
    const calledOff = new AbortController();
    calledOff.abort(new Error('stopped'));
    await expect(service.getTreeChanges(server, repo, before, calledOff.signal)).rejects.toThrow('stopped');
  });

  it('refuses a folder that is not the top of its working tree, and one that is gone', async () => {
    mkdirSync(join(repo, 'sub'));
    await expect(service.getTreeState(server, join(repo, 'sub'))).rejects.toThrow('not the top');
    await expect(service.getTreeState(server, join(root, 'gone'))).rejects.toThrow('not there');
  });
});
