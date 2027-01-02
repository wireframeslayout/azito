// What the hub finds when it looks at a push step: a real work folder with a real `origin` on disk, and a made-up provider.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../../../shared/db/Database';
import { resolveCurrentHostEnv } from '../../../../shared/os/hostEnv';
import { TaskTempFiles } from '../../../../shared/os/taskTempFiles';
import { GitProviderHttpError, type RemotePullRequest } from '../../../git/providers/types';
import type { ProjectRepositoryWithToken } from '../../../projects/Project';
import { LocalTransport } from '../../../servers/transport/LocalTransport';
import { batchPullRequestContent } from '../../batch/batchPullRequest';
import type { RunTarget, WorkflowRunSnapshot } from '../../snapshot/RunSnapshotContent';
import { PushCheck, type PushCheckDeps } from './PushCheck';
import type { PushAsked } from '../StepRuntime';

const TOKEN = 'ghp_DoNotShowThisToken';
const URL = 'https://example.invalid/o/r/pull/1';
const repository = { id: 4, provider: 'github', url: 'https://github.com/o/r', owner: 'o', repoName: 'r', token: TOKEN } as ProjectRepositoryWithToken;

let root: string;
let work: string;
let db: SqliteDatabase;
let transport: LocalTransport;
let target: RunTarget;
let registered: ProjectRepositoryWithToken | null;
let hasKey: boolean;
let find: ReturnType<typeof vi.fn<PushCheckDeps['gitProvider']['findPullRequestByBranch']>>;
let create: ReturnType<typeof vi.fn<PushCheckDeps['gitProvider']['createPullRequest']>>;
/** What the registered repository says the branch is at: by default what is checked out. */
let headThere: ReturnType<typeof vi.fn<PushCheckDeps['gitProvider']['getBranchHeadSha']>>;
let warnings: string[];
let defaultBranch: ReturnType<typeof vi.fn<PushCheckDeps['gitProvider']['getDefaultBranch']>>;
let rewrite: ReturnType<typeof vi.fn<PushCheckDeps['gitProvider']['updatePullRequestBody']>>;

const git = (cwd: string, ...args: string[]): string => execFileSync(
  'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { cwd, encoding: 'utf-8', stdio: 'pipe' },
);
const commit = (name: string): void => {
  fs.writeFileSync(path.join(work, name), name);
  git(work, 'add', '-A');
  git(work, 'commit', '-m', name);
};
const push = (): void => { git(work, 'push', 'origin', 'topic'); };
const pr = (more: Partial<RemotePullRequest> = {}): RemotePullRequest => ({ headBranch: 'topic', baseBranch: 'main', fromFork: false, htmlUrl: URL, ...more } as RemotePullRequest);
const refused = (status: number): GitProviderHttpError => new GitProviderHttpError(`GitHub API ${status}: ${TOKEN}`, status, null);

const checker = (more: Partial<PushCheckDeps> = {}): PushCheck => new PushCheck({
  db,
  store: { snapshot: () => ({ target } as WorkflowRunSnapshot) },
  taskRepo: { findByRun: () => ({ worktreePath: work, worktreeBranch: 'topic' }) } as unknown as PushCheckDeps['taskRepo'],
  serverRepo: { findByName: () => ({ name: 'local', type: 'local' }) } as unknown as PushCheckDeps['serverRepo'],
  transportFactory: { getTransport: () => transport },
  workspace: { assertPlace: async () => undefined },
  projectRepo: { findRepositoryById: () => registered, findById: () => ({ repositories: [repository] }) as never },
  gitProvider: { findPullRequestByBranch: find, createPullRequest: create, getBranchHeadSha: headThere, getDefaultBranch: defaultBranch, updatePullRequestBody: rewrite, hasCredential: () => hasKey },
  warn: (message) => warnings.push(message),
  retryDelaysMs: [1, 1],
  requestMs: 200,
  ...more,
});
const ASKED: PushAsked = { told: false, since: null };
const look = (calledOff = new AbortController().signal, asked: Partial<PushAsked> = {}) => (
  checker().check({ taskId: 7, runId: 9 }, calledOff, { ...ASKED, ...asked })
);

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-push-check-')));
  work = path.join(root, 'work');
  git(root, 'init', '--bare', '-b', 'main', 'origin.git');
  git(root, 'init', '-b', 'main', 'work');
  commit('first');
  git(work, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
  git(work, 'push', 'origin', 'main');
  git(work, 'checkout', '-b', 'topic');
  commit('change');
  push();
  const host = resolveCurrentHostEnv();
  transport = new LocalTransport({ bin: 'tmux', baseArgs: [] }, 'http://hub', host, TaskTempFiles.fromHostEnv(host), { platform: host.platform as 'linux', arch: 'x64' });
  db = openDatabase(':memory:');
  target = {
    server: { name: 'local' },
    branches: { base: 'main', target: 'main', work: 'topic' },
    task: { title: 'Filter the list', description: 'by date', skipPr: false },
    repository: { id: 4, provider: 'github', url: 'https://github.com/o/r', owner: 'o', repoName: 'r', tokenDigest: 'x' },
  } as RunTarget;
  registered = repository;
  hasKey = true;
  find = vi.fn(async () => null);
  create = vi.fn(async () => pr());
  defaultBranch = vi.fn(async () => 'main');
  rewrite = vi.fn(async () => {});
  headThere = vi.fn(async () => git(work, 'rev-parse', 'HEAD').trim());
  warnings = [];
});
afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('what is pushed', { timeout: 60_000 }, () => {
  it('finds a commit made after the push', async () => {
    commit('later');
    expect(await look()).toEqual({ type: 'missing', lacks: [{ kind: 'not_pushed' }] });
    expect(create).not.toHaveBeenCalled();
  });

  it('counts the tracked changes that are not committed, and names the new files once', async () => {
    fs.writeFileSync(path.join(work, 'change'), 'edited');
    fs.writeFileSync(path.join(work, 'new'), 'x');
    const found = { files: { left: { total: 1, names: ['new'] } }, untracked: ['new'] };
    expect(await look()).toEqual({ type: 'missing', found, lacks: [{ kind: 'uncommitted', files: 1 }, { kind: 'untracked', names: ['new'], total: 1 }] });
    expect(await look(undefined, { told: true })).toEqual({ type: 'missing', found, lacks: [{ kind: 'uncommitted', files: 1 }] });
  });

  it('asks about new files alone once, and then is done with them named', async () => {
    const names = ['-dash', 'with space', '日本語', ...(process.platform === 'win32' ? [] : ['line\nbreak'])];
    for (const name of names) fs.writeFileSync(path.join(work, name), 'x');
    const verdict = await look();
    expect(verdict).toMatchObject({ type: 'missing', lacks: [{ kind: 'untracked', total: names.length }] });
    expect([...verdict.found!.untracked!].sort()).toEqual([...names].sort());
    expect(await look(undefined, { told: true })).toMatchObject({ type: 'verified', prUrl: URL, found: { files: { left: { total: names.length } } } });
  });

  it('asks about a new file where there is no commit yet, and a person where it is still none', async () => {
    git(work, 'reset', '--hard', 'main');
    fs.writeFileSync(path.join(work, 'new'), 'x');
    expect(await look()).toMatchObject({ type: 'missing', lacks: [{ kind: 'untracked', names: ['new'] }] });
    expect(await look(undefined, { told: true })).toMatchObject({ type: 'no_changes', found: { files: { left: { total: 1 } } } });
  });

  it('does not take a sub-thread of a batch with new files left and no commit as done', async () => {
    git(work, 'reset', '--hard', 'main');
    fs.writeFileSync(path.join(work, 'new'), 'x');
    db.pragma('foreign_keys = OFF');
    db.prepare("INSERT INTO runs (id, task_id, number, status, start_request_id) VALUES (9, 7, 1, 'running', 'req')").run();
    db.prepare("INSERT INTO run_item_attempts (item_id, number, kind, start_request_id) VALUES (1, 1, 'work', 'req')").run();
    expect(await look(undefined, { told: true })).toMatchObject({ type: 'no_changes' });
  });

  it('names the first of very many new files, and remembers none where they are too many', async () => {
    fs.mkdirSync(path.join(work, 'many'));
    for (let i = 0; i < 3000; i += 1) fs.writeFileSync(path.join(work, 'many', String(i).padStart(5, '0')), '');
    const verdict = await look(undefined, { told: true });
    expect(verdict.found!.files.left).toEqual({ total: 3000, names: [], folders: [{ path: 'many/', count: 3000 }] });
    expect(verdict.found!.untracked).toBeNull();
  });

  it('counts a folder in one line where the names would be cut, so that a new source stays in sight', async () => {
    fs.mkdirSync(path.join(work, '__pycache__'));
    for (let i = 0; i < 12; i += 1) fs.writeFileSync(path.join(work, '__pycache__', `${i}.pyc`), '');
    fs.writeFileSync(path.join(work, 'z_source.py'), 'x');
    expect((await look(undefined, { told: true })).found!.files.left)
      .toEqual({ total: 13, names: ['z_source.py'], folders: [{ path: '__pycache__/', count: 12 }] });
  });

  it('says what was committed since the step began', async () => {
    const since = git(work, 'rev-parse', 'HEAD').trim();
    expect((await look(undefined, { since })).found).toBeUndefined();
    commit('added-by-push');
    push();
    expect(await look(undefined, { since })).toMatchObject({ type: 'verified', found: { files: { added: { total: 1, names: ['added-by-push'] } } } });
  });

  it('does not take a branch `origin` has never had, or one that only ends the same, as pushed', async () => {
    git(work, 'push', 'origin', 'topic:refs/heads/other/topic');
    git(work, 'push', 'origin', '--delete', 'topic');
    expect(await look()).toEqual({ type: 'missing', lacks: [{ kind: 'not_pushed' }] });
  });

  it('says that there is no change, which is not done', async () => {
    git(work, 'reset', '--hard', 'main');
    expect(await look()).toEqual({ type: 'no_changes' });
  });

  it('takes a sub-thread of a batch with no change as done', async () => {
    git(work, 'reset', '--hard', 'main');
    db.pragma('foreign_keys = OFF');
    db.prepare("INSERT INTO runs (id, task_id, number, status, start_request_id) VALUES (9, 7, 1, 'running', 'req')").run();
    db.prepare("INSERT INTO run_item_attempts (item_id, number, kind, start_request_id) VALUES (1, 1, 'work', 'req')").run();
    expect(await look()).toEqual({ type: 'verified', prUrl: null });
    expect(find).not.toHaveBeenCalled();
  });

  it('only reads from `origin`', async () => {
    const run = vi.spyOn(transport, 'run');
    await look();
    const asked = run.mock.calls.map(([spec]) => spec.args.filter((arg) => !arg.startsWith('core.') && arg !== '-c')[0]);
    expect([...new Set(asked)].sort()).toEqual(['ls-remote', 'rev-list', 'rev-parse', 'status']);
  });

  it('cannot tell when `origin` cannot be read, and shows nothing of its URL', async () => {
    git(work, 'remote', 'set-url', 'origin', `file://${root}/${TOKEN}/gone.git`);
    const verdict = await look();
    expect(verdict).toEqual({ type: 'unverifiable', code: 'origin_unreadable' });
    expect(JSON.stringify([verdict, warnings])).not.toContain(TOKEN);
  });

  it('does not count what is untracked inside a submodule', async () => {
    const sub = path.join(root, 'sub');
    git(root, 'init', '-b', 'main', 'sub');
    git(sub, 'commit', '--allow-empty', '-m', 'in sub');
    git(work, '-c', 'protocol.file.allow=always', 'submodule', 'add', sub, 'module');
    git(work, 'commit', '-qm', 'add the submodule');
    push();
    fs.writeFileSync(path.join(work, 'module', 'built'), 'x');
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
  });

  it('cannot tell when the worktree is not where the run left it', async () => {
    const moved = checker({ workspace: { assertPlace: async () => { throw new Error('branch_changed: /w is on x, not on topic'); } } });
    expect(await moved.check({ taskId: 7, runId: 9 }, new AbortController().signal, ASKED)).toEqual({ type: 'unverifiable', code: 'branch_changed' });
  });
});

describe('the pull request', { timeout: 60_000 }, () => {
  it('is opened by the hub where there is none, as a Unit has it opened', async () => {
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(create).toHaveBeenCalledWith(repository, { head: 'topic', base: 'main', title: 'Filter the list', body: 'by date\n\n----\n\nAZITO Task #7' }, { signal: expect.any(AbortSignal) });
  });

  it('that is there already is used, and no second one is opened', async () => {
    find.mockResolvedValue(pr());
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(create).not.toHaveBeenCalled();
  });

  it('that goes into another branch is used as it is, and the run is told where it goes', async () => {
    find.mockResolvedValue(pr({ number: 3, baseBranch: 'old' }));
    const otherBase = { number: 3, base: 'old', shown: 'main' };
    expect(await look()).toEqual({ type: 'verified', prUrl: URL, otherBase });
    // Where the run was shown the default branch, that is what it is compared with.
    target.branches.target = '';
    expect(await look()).toEqual({ type: 'verified', prUrl: URL, otherBase });
    hasKey = false;
    expect(await look()).toEqual({ type: 'verified', prUrl: URL, otherBase });
    find.mockResolvedValue(pr({ number: 3 }));
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(create).not.toHaveBeenCalled();
    expect(rewrite).not.toHaveBeenCalled();
  });

  it('that someone opened into another branch while the hub was about to is told of too', async () => {
    find.mockResolvedValueOnce(null).mockResolvedValue(pr({ number: 3, baseBranch: 'old' }));
    create.mockRejectedValue(refused(422));
    expect(await look()).toEqual({ type: 'verified', prUrl: URL, otherBase: { number: 3, base: 'old', shown: 'main' } });
  });

  it('holds nothing someone outside asked, only the number of the issue', async () => {
    target.task.external = { title: 'Filter the list', description: 'by date' };
    const checked = checker({
      taskRepo: {
        findByRun: () => ({ worktreePath: work, worktreeBranch: 'topic', projectId: 1 }),
        findThreadTask: () => ({ source: 'github', sourceRef: 'https://github.com/o/r/issues/8' }),
      } as unknown as PushCheckDeps['taskRepo'],
    });
    await checked.check({ taskId: 7, runId: 9 }, new AbortController().signal, ASKED);
    expect(create).toHaveBeenCalledWith(
      repository, { head: 'topic', base: 'main', title: 'Issue #8 (AZITO task 7)', body: 'Issue #8\n\n----\n\nAZITO Task #7' }, expect.anything(),
    );
  });

  it('names the issue an automation started the run for, and none of another repository', async () => {
    target.task.external = { title: 'Closes #1', description: 'by date' };
    const checked = checker({
      taskRepo: {
        findByRun: () => ({ worktreePath: work, worktreeBranch: 'topic', projectId: 1 }),
        findThreadTask: () => ({ source: 'local', sourceRef: null }),
      } as unknown as PushCheckDeps['taskRepo'],
    });
    db.pragma('foreign_keys = OFF');
    db.prepare("INSERT INTO runs (id, task_id, number, status, start_request_id) VALUES (9, 7, 1, 'running', 'req')").run();
    const fire = db.prepare("INSERT INTO automation_fires (automation_id, number, kind, automation_rev, state, start_request_id, input_json) VALUES (1, ?, 'due', 1, 'started', 'req', ?)");
    const issue = (url: string) => JSON.stringify({ title: 'Closes #1', issue: { source: { provider: 'github', host: 'github.com' }, number: 12, title: 'Closes #1', url } });
    fire.run(1, issue('https://github.com/o/r/issues/12'));
    await checked.check({ taskId: 7, runId: 9 }, new AbortController().signal, ASKED);
    expect(create.mock.calls[0][1]).toMatchObject({ title: 'Issue #12 (AZITO task 7)', body: 'Issue #12\n\n----\n\nAZITO Task #7' });
    db.prepare('UPDATE automation_fires SET input_json = ?').run(issue('https://github.com/o/other/issues/12'));
    await checked.check({ taskId: 7, runId: 9 }, new AbortController().signal, ASKED);
    expect(create.mock.calls[1][1]).toMatchObject({ title: 'AZITO task 7', body: '----\n\nAZITO Task #7' });
  });

  it('that cannot be opened into a branch that is gone names the branch', async () => {
    const there = git(work, 'rev-parse', 'HEAD').trim();
    target.branches.target = 'release';
    headThere.mockImplementation(async (_repo, branch) => (branch === 'release' ? null : there));
    create.mockRejectedValue(refused(422));
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pr_base_missing: release' });
    headThere.mockImplementation(async () => there);
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pr_create_invalid: 422' });
  });

  it('of a fork is not counted (a closed one is not asked for)', async () => {
    find.mockResolvedValue(pr({ fromFork: true, htmlUrl: 'https://example.invalid/fork' }));
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('is not looked for in a run that is to make none', async () => {
    target.task.skipPr = true;
    expect(await look()).toEqual({ type: 'verified', prUrl: null });
    expect(find).not.toHaveBeenCalled();
  });

  it('is not checked where no repository is registered', async () => {
    target.repository = null;
    expect(await look()).toEqual({ type: 'pr_not_checked' });
  });

  it('without a key is only looked for, never opened', async () => {
    hasKey = false;
    expect(await look()).toEqual({ type: 'keyless_no_pr' });
    find.mockRejectedValueOnce(refused(404));
    expect(await look()).toEqual({ type: 'keyless_no_pr' });
    find.mockResolvedValue(pr());
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ['another name', { repoName: 'other' }],
    ['another address', { url: 'https://ghe.example.invalid/o/r' }],
    ['another service', { provider: 'gitlab' }],
    ['plain HTTP', { url: 'http://github.com/o/r' }],
  ])('is not looked for in a repository given %s since the start', async (_what, changed) => {
    registered = { ...repository, ...changed } as ProjectRepositoryWithToken;
    expect(await look()).toEqual({ type: 'unverifiable', code: 'repository_changed' });
    expect(headThere).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it.each([['another commit', 'a'.repeat(40)], ['no such branch', null]])(
    'is neither looked for nor opened where the registered repository has %s', async (_what, there) => {
      headThere.mockResolvedValue(there);
      expect(await look()).toEqual({ type: 'unverifiable', code: 'pushed_elsewhere' });
      // Read again for a while: a push can take a moment to be seen.
      expect(headThere).toHaveBeenCalledTimes(3);
      expect(find).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    },
  );

  it.each([['with a key', true], ['without a key', false]])('is waited for where the push is not yet seen, %s', async (_how, key) => {
    hasKey = key;
    if (!key) find.mockResolvedValue(pr());
    headThere.mockResolvedValueOnce(null).mockResolvedValueOnce('a'.repeat(40));
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(headThere).toHaveBeenCalledTimes(3);
  });

  it('is not waited for any further once the check is called off', async () => {
    headThere.mockResolvedValue(null);
    const calledOff = new AbortController();
    const checking = checker({ retryDelaysMs: [60_000] }).check({ taskId: 7, runId: 9 }, calledOff.signal, ASKED);
    await vi.waitFor(() => expect(headThere).toHaveBeenCalled(), { timeout: 20_000 });
    calledOff.abort();
    await checking;
    expect(headThere).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it('says the key is refused where no branch is answered because the repository cannot be read', async () => {
    headThere.mockResolvedValue(null);
    defaultBranch.mockRejectedValue(refused(404));
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pr_lookup_refused: 404' });
    expect(create).not.toHaveBeenCalled();
  });

  it('has the default branch read before it is opened, again after a failure of a moment', async () => {
    target.branches.target = '';
    defaultBranch.mockRejectedValueOnce(refused(502)).mockResolvedValue('trunk');
    create.mockResolvedValue(pr({ baseBranch: 'trunk' }));
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][1].base).toBe('trunk');
  });

  it('found without a key passes the same test of the head', async () => {
    hasKey = false;
    find.mockResolvedValue(pr());
    headThere.mockResolvedValue('a'.repeat(40));
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pushed_elsewhere' });
    headThere.mockRejectedValueOnce(refused(404));
    expect(await look()).toEqual({ type: 'pr_not_checked' });
  });

  it('is tried again after a failure of a moment', async () => {
    find.mockRejectedValueOnce(refused(502)).mockRejectedValueOnce(new Error('socket hang up'));
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
  });

  it('is asked to be opened once, whatever comes of it', async () => {
    for (const [failure, code] of [
      [refused(500), 'pr_unreachable'], [refused(403), 'pr_create_refused: 403'], [refused(422), 'pr_create_invalid: 422'],
    ] as const) {
      create.mockClear().mockRejectedValue(failure);
      const verdict = await look();
      expect(verdict).toEqual({ type: 'unverifiable', code });
      expect(create).toHaveBeenCalledTimes(1);
      expect(JSON.stringify([verdict, warnings])).not.toContain(TOKEN);
    }
    find.mockRejectedValue(refused(401));
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pr_lookup_refused: 401' });
  });

  it('that did not answer in time is looked for, and not asked for again', async () => {
    create.mockImplementation(() => new Promise(() => {}));
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pr_unreachable' });
    expect(create).toHaveBeenCalledTimes(1);
    create.mockClear().mockImplementation(() => {
      find.mockResolvedValue(pr());
      return new Promise(() => {});
    });
    find.mockResolvedValue(null);
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('is not waited for without end', async () => {
    find.mockImplementation(() => new Promise(() => {}));
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pr_unreachable' });
    expect(find).toHaveBeenCalledTimes(3);
  });

  it('opened in the meantime by someone else is the one', async () => {
    create.mockImplementation(async () => {
      find.mockResolvedValue(pr());
      throw refused(422);
    });
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
  });

  it.each([undefined, '', 'not a url', 'javascript:alert(1)'])('without a web address (%s) is not taken for one', async (said) => {
    create.mockResolvedValue(pr({ htmlUrl: said as string }));
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pr_url_missing' });
  });

  it('keeps no user or key of the address it is answered with', async () => {
    create.mockResolvedValue(pr({ htmlUrl: `https://someone:${TOKEN}@example.invalid/o/r/pull/1?token=${TOKEN}` }));
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
  });

  it('is not opened once the check has been called off', async () => {
    const calledOff = new AbortController();
    find.mockImplementation(async () => {
      calledOff.abort();
      return null;
    });
    await look(calledOff.signal);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('a check that is called off', { timeout: 60_000 }, () => {
  /** A server that takes a connection and never answers; `open` counts those that have not been closed. */
  async function silent(): Promise<{ url: string; open: () => number; asked: () => number; close: () => void }> {
    const sockets = new Set<net.Socket>();
    let taken = 0;
    const server = net.createServer((socket) => {
      sockets.add(socket);
      taken += 1;
      socket.on('error', () => undefined);
      socket.on('data', () => undefined);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
      url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/o/r.git`,
      open: () => sockets.size,
      asked: () => taken,
      close: () => {
        for (const socket of sockets) socket.destroy();
        server.close();
      },
    };
  }

  /** Calls it off once `reached` holds, and says how long the check took to end after that. */
  async function endedAfter(reached: () => boolean, more: Partial<PushCheckDeps> = {}): Promise<number> {
    const calledOff = new AbortController();
    const checking = checker({ requestMs: 60_000, ...more }).check({ taskId: 7, runId: 9 }, calledOff.signal, ASKED);
    await vi.waitFor(() => expect(reached()).toBe(true), { timeout: 20_000 });
    const at = Date.now();
    calledOff.abort();
    await checking;
    return Date.now() - at;
  }

  it('ends the git that asks a silent `origin`', async () => {
    const origin = await silent();
    try {
      git(work, 'remote', 'set-url', 'origin', origin.url);
      expect(await endedAfter(() => origin.open() > 0)).toBeLessThan(2_000);
      await vi.waitFor(() => expect(origin.open()).toBe(0), { timeout: 5_000 });
    } finally {
      origin.close();
    }
  });

  it.each(['head', 'find', 'create'] as const)('does not wait for a silent provider (%s), and hands it the signal', async (which) => {
    let handed: AbortSignal | undefined;
    const never = (opts?: { signal?: AbortSignal }): Promise<never> => {
      handed = opts?.signal;
      return new Promise(() => {});
    };
    if (which === 'head') headThere.mockImplementation((_repo, _branch, opts) => never(opts));
    if (which === 'find') find.mockImplementation((_repo, _branch, opts) => never(opts));
    if (which === 'create') create.mockImplementation((_repo, _params, opts) => never(opts));
    expect(await endedAfter(() => handed !== undefined)).toBeLessThan(500);
    expect(handed!.aborted).toBe(true);
    if (which !== 'create') expect(create).not.toHaveBeenCalled();
  });

  it('does not wait out the pause before another try', async () => {
    find.mockRejectedValue(refused(502));
    expect(await endedAfter(() => find.mock.calls.length > 0, { retryDelaysMs: [60_000] })).toBeLessThan(500);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('the pull request of a batch', { timeout: 60_000 }, () => {
  /** Three sub-threads: one from an issue of the repository, one from another's, one skipped. */
  const batched = (): PushCheck => {
    db.pragma('foreign_keys = OFF');
    db.prepare("INSERT INTO run_steps (id, run_id, step_id, attempt, lane, state) VALUES (1, 9, 'items', 1, 0, 'done')").run();
    const item = db.prepare(`INSERT INTO run_items (run_step_id, seq, thread_id, after_json, fingerprint, state, reason, ended_at)
      VALUES (1, ?, ?, '[]', 'f', ?, ?, datetime('now'))`);
    item.run(0, 11, 'done', null);
    item.run(1, 12, 'done', 'carried');
    item.run(2, 13, 'skipped', 'merge_check: parent_moved: /secret/path');
    const sources: Record<number, string> = {
      11: 'https://github.com/o/r/issues/1', 12: 'https://github.com/x/y/issues/2', 13: 'https://github.com/o/r/issues/3',
    };
    const titles = { 11: 'Closes #99 @someone', 12: 'second', 13: 'third' };
    const snapshot = {
      target,
      steps: [{ id: 'items', kind: 'threads' }],
      batch: { items: Object.entries(titles).map(([threadId, title]) => ({ threadId: Number(threadId), title })) },
    } as unknown as WorkflowRunSnapshot;
    return checker({
      store: { snapshot: () => snapshot },
      taskRepo: {
        findByRun: () => ({ worktreePath: work, worktreeBranch: 'topic', projectId: 1 }),
        findThreadTask: (id: number) => ({ source: 'github', sourceRef: sources[id] }),
      } as unknown as PushCheckDeps['taskRepo'],
    });
  };
  /** What the hub writes of these. */
  const body = batchPullRequestContent({
    taskId: 7,
    title: 'Filter the list',
    outside: false,
    items: [
      { threadId: 11, title: 'Closes #99 @someone', skipped: false, reason: null, issueNumber: 1 },
      { threadId: 12, title: 'second', skipped: false, reason: 'carried', issueNumber: null },
      { threadId: 13, title: 'third', skipped: true, reason: 'merge_check: parent_moved: /secret/path', issueNumber: 3 },
    ],
  }).body;

  it('is opened with the list of its sub-threads, closing the issues of what is in', async () => {
    expect(await batched().check({ taskId: 7, runId: 9 }, new AbortController().signal, ASKED)).toEqual({ type: 'verified', prUrl: URL });
    expect(create).toHaveBeenCalledWith(repository, { head: 'topic', base: 'main', title: 'Filter the list', body }, expect.anything());
  });

  it('writes the list over on a pull request whose body is still the hub\'s, and leaves any other', async () => {
    const before = batchPullRequestContent({ taskId: 7, title: 't', outside: false, items: [] }).body;
    const checked = batched();
    const check = () => checked.check({ taskId: 7, runId: 9 }, new AbortController().signal, ASKED);
    find.mockResolvedValue(pr({ number: 3, body: before }));
    expect(await check()).toEqual({ type: 'verified', prUrl: URL });
    expect(rewrite).toHaveBeenCalledWith(repository, 3, body, expect.anything());
    rewrite.mockClear();
    for (const untouched of [body, `${before}\nedited`, 'written by the agent', null]) {
      find.mockResolvedValue(pr({ number: 3, body: untouched }));
      expect(await check()).toEqual({ type: 'verified', prUrl: URL });
    }
    expect(rewrite).not.toHaveBeenCalled();
    // The pull request is there also where its body cannot be written.
    find.mockResolvedValue(pr({ number: 3, body: before }));
    rewrite.mockRejectedValue(refused(403));
    expect(await check()).toEqual({ type: 'verified', prUrl: URL });
    expect(warnings).toEqual(['[steps] the body of pull request 3 was not brought up to date: 403']);
    expect(create).not.toHaveBeenCalled();
  });

  it('gives the agent the same title and body where the hub has no key', async () => {
    hasKey = false;
    expect(await batched().check({ taskId: 7, runId: 9 }, new AbortController().signal, ASKED))
      .toEqual({ type: 'keyless_no_pr', content: { title: 'Filter the list', body } });
    expect(create).not.toHaveBeenCalled();
  });
});
