// What the git routes answered before they moved onto the contract (#774). The snapshot is from that code.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { execFileSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import gitRoutes, { type GitRouteOptions } from '../modules/git/routes';
import { LocalTransport } from '../modules/servers/transport/LocalTransport';
import { RemoteWorktreeService } from '../modules/git/RemoteWorktreeService';
import { TaskTempFiles } from '../shared/os/taskTempFiles';
import { resolveCurrentHostEnv } from '../shared/os/hostEnv';
import { toHostProfile } from '../shared/os/hostProfile';
import { recordResponses, type Call } from '../test/recordResponses';

const hostEnv = resolveCurrentHostEnv();
const profile = toHostProfile(hostEnv.platform, hostEnv.arch);
const transport = new LocalTransport({ bin: 'tmux', baseArgs: [] } as never, 'http://hub', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), profile);
const server = { name: 'local', type: 'local', hostProfile: profile };
// A fixed author and date: the commit hashes are the same on every run.
const GIT_ENV = { ...process.env, GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' };

let app: FastifyInstance;
let root: string;
let repo: string;

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: repo, env: GIT_ENV });

beforeAll(async () => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'contract-git-')));
  repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false'); // Git for Windows turns it on; the server's git runs with the repository's setting.
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git('add', '-A');
  git('commit', '-qm', 'first');
  git('worktree', 'add', '-q', '-b', 'feat', path.join(repo, '.worktrees', 'task-1'));
  git('worktree', 'add', '-q', '-b', 'gone', path.join(repo, '.worktrees', 'task-9'));
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  app = Fastify();
  await app.register(gitRoutes, {
    serverRepo: { findByName: (name: string) => (name === 'local' ? server : null) },
    transportFactory: { getTransport: () => transport, hostProfileFor: () => profile },
    taskRepo: { findById: (id: number) => (id === 1 ? { id, projectId: 1, title: 't', status: 'open', worktreePath: path.join(repo, '.worktrees', 'task-1') } : null) },
    projectServerRepo: { find: (id: number) => (id === 1 ? { workingDirectory: repo } : null) },
    worktreeServiceFactory: { create: (t: ConstructorParameters<typeof RemoteWorktreeService>[0]) => new RemoteWorktreeService(t) },
    projectRepo: { findAll: () => [{ repositories: [{ url: 'https://github.com/o/r.git', provider: 'github', owner: 'o', repoName: 'r', hasToken: true }] }] },
    gitProvider: { listAccessibleRepositories: async () => { throw new Error('no login'); } },
  } as unknown as GitRouteOptions);
});
afterAll(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function calls(): Call[] {
  const git_ = '/api/servers/local/git';
  const p = `path=${encodeURIComponent(repo)}`;
  return [
    ['GET', `${git_}/commits?${p}`],
    ['GET', `${git_}/commits?${p}&base=main`],
    ['GET', `${git_}/commits?${p}&base=--x`],
    ['GET', `${git_}/commits`],
    ['GET', `${git_}/commits?path=${encodeURIComponent(root)}`],
    ['GET', '/api/servers/none/git/commits?path=/x'],
    ['GET', `${git_}/diff?${p}`],
    ['GET', `${git_}/diff?${p}&scope=base&base=main&includeUncommitted=false`],
    ['GET', `${git_}/diff?${p}&scope=nope`],
    ['GET', `${git_}/diff?${p}&commit=zz`],
    ['GET', `${git_}/diff`],
    ['GET', `${git_}/worktrees?project_id=1`],
    ['GET', `${git_}/worktrees`],
    ['GET', `${git_}/worktrees?project_id=2`],
    ['GET', '/api/repository-candidates'],
    ['GET', '/api/repository-candidates?q=r&provider=github'],
    ['GET', '/api/repository-candidates?provider=x'],
  ];
}

describe('git routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, calls(), { [root]: '<root>' })).toMatchSnapshot();
  });
});
