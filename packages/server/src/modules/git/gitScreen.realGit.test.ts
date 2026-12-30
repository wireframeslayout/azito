import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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

    await expect(service.getDiff(server, tree, '', undefined, { scope: 'uncommitted', worktree: true })).rejects.toMatchObject({ code: 'worktree_gone' });
    await expect(service.getCommits(server, tree, 'main', { worktree: true })).rejects.toMatchObject({ code: 'worktree_gone' });
    await expect(service.getDiff(server, join(repo, '.worktrees', 'never'), '', undefined, { scope: 'uncommitted', worktree: true }))
      .rejects.toMatchObject({ code: 'worktree_gone' });

    const app = Fastify();
    app.setErrorHandler((error, _request, reply) => { const mapped = mapAppError(error)!; return reply.status(mapped.status).send(mapped.body); });
    await app.register(gitRoutes, { serverRepo: { findByName: () => server } as unknown as IServerRepository, transportFactory: factory });
    const answer = await app.inject({ url: `/api/servers/local/git/diff?scope=uncommitted&worktree=1&path=${encodeURIComponent(tree)}` });
    await app.close();
    expect([answer.statusCode, answer.json().code]).toEqual([409, 'worktree_gone']);
  });

  it('a folder under the repository is still read when it is not said to be a working tree', async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'sub'));
    await expect(service.getCommits(server, join(repo, 'sub'), 'main')).resolves.toHaveLength(1);
  });
});

describe('the files git does not track yet', () => {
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
