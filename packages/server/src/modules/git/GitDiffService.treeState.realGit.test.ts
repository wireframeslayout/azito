import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
    expect(await after(() => { git('checkout', '-q', '-b', 'other'); })).toEqual({ files: [], head: null, branch: { from: 'main', to: 'other' } });
  });

  it('reads the same where the settings add to what status prints', async () => {
    git('stash', 'push', '-q', '--', 'a.txt');
    git('config', 'status.showStash', 'true');
    git('config', 'status.branch', 'true');
    git('config', 'status.relativePaths', 'true');
    expect(await filesAfter(() => write('b.txt', 'other\n'))).toEqual(['b.txt']);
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

  it('refuses a folder that is not the top of its working tree, and one that is gone', async () => {
    mkdirSync(join(repo, 'sub'));
    await expect(service.getTreeState(server, join(repo, 'sub'))).rejects.toThrow('not the top');
    await expect(service.getTreeState(server, join(root, 'gone'))).rejects.toThrow('not there');
  });
});
