// What the hub finds when it looks at a push step: a real work folder with a real `origin` on disk, and a made-up provider.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../../../shared/db/Database';
import { resolveCurrentHostEnv } from '../../../../shared/os/hostEnv';
import { TaskTempFiles } from '../../../../shared/os/taskTempFiles';
import { GitProviderHttpError, type RemotePullRequest } from '../../../git/providers/types';
import type { ProjectRepositoryWithToken } from '../../../projects/Project';
import { LocalTransport } from '../../../servers/transport/LocalTransport';
import type { RunTarget, WorkflowRunSnapshot } from '../../snapshot/RunSnapshotContent';
import { PushCheck, type PushCheckDeps } from './PushCheck';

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
let warnings: string[];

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
const pr = (more: Partial<RemotePullRequest> = {}): RemotePullRequest => ({ headBranch: 'topic', fromFork: false, htmlUrl: URL, ...more } as RemotePullRequest);
const refused = (status: number): GitProviderHttpError => new GitProviderHttpError(`GitHub API ${status}: ${TOKEN}`, status, null);

const checker = (more: Partial<PushCheckDeps> = {}): PushCheck => new PushCheck({
  db,
  store: { snapshot: () => ({ target } as WorkflowRunSnapshot) },
  taskRepo: { findByRun: () => ({ worktreePath: work, worktreeBranch: 'topic' }) } as unknown as PushCheckDeps['taskRepo'],
  serverRepo: { findByName: () => ({ name: 'local', type: 'local' }) } as unknown as PushCheckDeps['serverRepo'],
  transportFactory: { getTransport: () => transport },
  workspace: { assertPlace: async () => undefined },
  projectRepo: { findRepositoryById: () => registered, findById: () => ({ repositories: [repository] }) as never },
  gitProvider: { findPullRequestByBranch: find, createPullRequest: create, hasCredential: () => hasKey },
  warn: (message) => warnings.push(message),
  retryDelaysMs: [1, 1],
  requestMs: 200,
  ...more,
});
const look = (calledOff = new AbortController().signal) => checker().check({ taskId: 7, runId: 9 }, calledOff);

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

  it('counts what is not committed, new files included', async () => {
    fs.writeFileSync(path.join(work, 'change'), 'edited');
    fs.writeFileSync(path.join(work, 'new'), 'x');
    expect(await look()).toEqual({ type: 'missing', lacks: [{ kind: 'uncommitted', files: 2 }] });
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

  it('cannot tell when the worktree is not where the run left it', async () => {
    const moved = checker({ workspace: { assertPlace: async () => { throw new Error('branch_changed: /w is on x, not on topic'); } } });
    expect(await moved.check({ taskId: 7, runId: 9 }, new AbortController().signal)).toEqual({ type: 'unverifiable', code: 'branch_changed' });
  });
});

describe('the pull request', { timeout: 60_000 }, () => {
  it('is opened by the hub where there is none, as a Unit has it opened', async () => {
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(create).toHaveBeenCalledWith(repository, { head: 'topic', base: 'main', title: 'Filter the list', body: 'by date\n\n----\n\nAZITO Task #7' });
  });

  it('that is there already is used, and no second one is opened', async () => {
    find.mockResolvedValue(pr());
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
    expect(create).not.toHaveBeenCalled();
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

  it('is not looked for in a repository registered anew since the start', async () => {
    registered = { ...repository, repoName: 'other' };
    expect(await look()).toEqual({ type: 'unverifiable', code: 'repository_changed' });
  });

  it('is tried again after a failure of a moment', async () => {
    find.mockRejectedValueOnce(refused(502)).mockRejectedValueOnce(new Error('socket hang up'));
    expect(await look()).toEqual({ type: 'verified', prUrl: URL });
  });

  it('is given up after three tries, and a refusal is not tried again', async () => {
    create.mockRejectedValue(refused(500));
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pr_unreachable' });
    expect(create).toHaveBeenCalledTimes(3);
    create.mockClear().mockRejectedValue(refused(403));
    const verdict = await look();
    expect(verdict).toEqual({ type: 'unverifiable', code: 'pr_create_refused: 403' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([verdict, warnings])).not.toContain(TOKEN);
    find.mockRejectedValue(refused(401));
    expect(await look()).toEqual({ type: 'unverifiable', code: 'pr_lookup_refused: 401' });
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
  const body = [
    '## Taken in (2)\n\n- Thread 11: `Closes #99 @someone`\n- Thread 12: `second`',
    '## Skipped (1)\n\n- Thread 13: `third` — `merge_check: parent_moved`',
    'Closes #1',
    '----',
    'AZITO task 7',
  ].join('\n\n');

  it('is opened with the list of its sub-threads, closing the issues of what is in', async () => {
    expect(await batched().check({ taskId: 7, runId: 9 }, new AbortController().signal)).toEqual({ type: 'verified', prUrl: URL });
    expect(create).toHaveBeenCalledWith(repository, { head: 'topic', base: 'main', title: 'Filter the list', body });
  });

  it('gives the agent the same title and body where the hub has no key', async () => {
    hasKey = false;
    expect(await batched().check({ taskId: 7, runId: 9 }, new AbortController().signal))
      .toEqual({ type: 'keyless_no_pr', content: { title: 'Filter the list', body } });
    expect(create).not.toHaveBeenCalled();
  });
});
