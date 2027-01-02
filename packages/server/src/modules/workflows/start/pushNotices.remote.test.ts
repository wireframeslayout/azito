// What the preview says by the remote's URL and the registered repository, and what folder it reads: no hub, only git.
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { LocalTransport } from '../../servers/transport/LocalTransport';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import type { RunTarget, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { pushNotices, type PushNoticeDeps } from './pushNotices';

let root: string;
let transport: LocalTransport;

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-push-')));
  const host = resolveCurrentHostEnv();
  transport = new LocalTransport({ bin: 'tmux', baseArgs: [] }, 'http://hub', host, TaskTempFiles.fromHostEnv(host), { platform: host.platform as 'linux', arch: 'x64' });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' });
};

let hasKey = true;

const deps = (): PushNoticeDeps => ({
  serverRepo: { findByName: () => ({ name: 'local', type: 'local' }) },
  transportFactory: { getTransport: () => transport },
  projectRepo: { findRepositoryById: () => ({}) },
  gitProvider: { hasCredential: () => hasKey },
} as unknown as PushNoticeDeps);

const snapshotOf = (more: Partial<RunTarget> = {}): WorkflowRunSnapshot => ({
  steps: [{ id: 'push', verify: 'push' }],
  target: { server: { name: 'local', workingDirectory: root }, task: { workingDirectory: null, skipPr: false }, repository: null, ...more },
} as unknown as WorkflowRunSnapshot);

const said = async (more: Partial<RunTarget> = {}): Promise<string[]> => (await pushNotices(snapshotOf(more), deps())).map((notice) => notice.code);
/** What would not go through; who opens the PR is told apart below. */
const codes = async (more: Partial<RunTarget> = {}): Promise<string[]> => (await said(more)).filter((code) => !code.startsWith('pr_by_'));

type Registered = [provider: string, url: string] | null;

it.each<[string, string, Registered, string[]]>([
  ['GitHub', 'https://github.com/o/r.git', null, []],
  ['GitHub with a slash at the end', 'https://github.com/o/r/', null, []],
  ['GitHub over SSH', 'git@github.com:o/r.git', ['github', 'https://github.com/o/r'], []],
  ['GitHub over SSH on port 443', 'ssh://git@ssh.github.com:443/o/r.git', null, []],
  ['a GitHub Enterprise that is registered', 'git@ghe.example.invalid:o/r.git', ['github', 'https://ghe.example.invalid/o/r'], []],
  ['a GitLab of one\'s own that is registered', 'ssh://git@git.example.invalid:2222/o/r.git', ['gitlab', 'https://git.example.invalid/o/r'], []],
  ['GitLab registered as GitLab', 'git@gitlab.com:o/r.git', ['gitlab', 'https://gitlab.com/o/r'], []],
  ['GitLab not registered', 'git@gitlab.com:o/r.git', null, ['pr_uncertain']],
  ['GitHub where GitLab is registered', 'https://github.com/o/r.git', ['gitlab', 'https://gitlab.com/o/r'], ['pr_uncertain']],
  ['a host that is not the registered one', 'git@git.example.invalid:o/r.git', ['github', 'https://github.com/o/r'], ['pr_uncertain']],
  ['Bitbucket, registered as something else', 'git@bitbucket.org:o/r.git', ['other', 'https://bitbucket.org/o/r'], ['pr_uncertain']],
  ['Bitbucket, not registered', 'https://bitbucket.org/o/r.git', null, ['pr_uncertain']],
])('sorts %s', async (_name, url, registered, expected) => {
  git(root, 'init', '-b', 'main');
  git(root, 'remote', 'add', 'origin', url);
  const repository = registered && ({ provider: registered[0], url: registered[1] } as RunTarget['repository']);
  expect(await codes({ repository })).toEqual(expected);
});

it('reads the worktree a run goes on in, which can have a remote of its own', async () => {
  const worktree = path.join(root, 'earlier');
  git(root, 'init', '-b', 'main');
  git(root, 'commit', '--allow-empty', '-m', 'init');
  git(root, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
  git(root, 'worktree', 'add', '-b', 'work', worktree);
  git(root, 'config', 'extensions.worktreeConfig', 'true');
  git(worktree, 'config', '--worktree', 'remote.origin.pushurl', 'https://bitbucket.org/o/r.git');
  expect(await codes()).toEqual([]);
  expect(await codes({ continues: { path: worktree, branch: 'work' } })).toEqual(['pr_uncertain']);
});

// A `git` that ignores the signal to stop, put first on PATH: sh, so not on Windows.
it.skipIf(process.platform === 'win32')('answers after 2 s when git does not end, and leaves no process behind', { timeout: 20_000 }, async () => {
  const pidFile = path.join(root, 'pid');
  fs.writeFileSync(path.join(root, 'git'), `#!/bin/sh\ntrap '' TERM\necho $$ > '${pidFile}'\nsleep 60\n`, { mode: 0o755 });
  vi.stubEnv('PATH', `${root}${path.delimiter}${process.env.PATH}`);
  const started = Date.now();
  expect(await codes()).toEqual([]);
  expect(Date.now() - started).toBeLessThan(3_500);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  const alive = (): boolean => {
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 10_000, interval: 100 });
});

describe('who opens the pull request', () => {
  const registered = { repository: { id: 1, provider: 'github', url: 'https://github.com/o/r', owner: 'o', repoName: 'r' } } as unknown as Partial<RunTarget>;
  const originAt = (url: string): void => {
    git(root, 'init', '-b', 'main');
    git(root, 'remote', 'add', 'origin', url);
  };

  afterEach(() => { hasKey = true; });

  it('says the hub where it has a key to the registered repository, else the AI', async () => {
    originAt('https://github.com/o/r.git');
    expect(await said(registered)).toEqual(['pr_by_hub']);
    expect(await said()).toEqual(['pr_by_agent']);
    hasKey = false;
    expect(await said(registered)).toEqual(['pr_by_agent']);
  });

  it('says nothing of it for a run without a PR, or where none can be opened', async () => {
    originAt('/srv/repo.git');
    // With a key the hub asks the registered repository itself, which the folder may be pushed on to.
    expect(await pushNotices(snapshotOf(registered), deps())).toEqual([{ code: 'pr_uncertain', stepId: 'push', registeredOnly: true }]);
    expect(await said()).toEqual(['pr_not_possible']);
    hasKey = false;
    expect(await said(registered)).toEqual(['pr_not_possible']);
    expect(await said({ ...registered, task: { workingDirectory: null, skipPr: true } } as unknown as Partial<RunTarget>)).toEqual([]);
  });
});
