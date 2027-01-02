// Read-only steps in the order a run takes them, with real git: what a person approved does not stop the run a second time,
// and nothing else gets past.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { toHostProfile } from '../../../shared/os/hostProfile';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import { GitDiffService } from '../../git/GitDiffService';
import type { RunRef } from '../../runs/Run';
import { LocalTransport } from '../../servers/transport/LocalTransport';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { ReadOnlyGuard } from './runtime/ReadOnlyGuard';
import type { StepSessionRow } from './runtime/SqliteStepSessionRepository';
import { StepRunner } from './StepRunner';
import { FakeStepRuntime } from './testing/fakeStepRuntime';
import { step } from './testing/snapshotSteps';
import { makeStepsRun } from './testing/stepRunFixture';
import { WaitingSteps } from './waitingSteps';

const done = { outcome: 'done' as const, summary: 's', reason: null, choice: null };
const host = resolveCurrentHostEnv();

let root: string;
let db: SqliteDatabase;
let runtime: FakeStepRuntime;
let runner: StepRunner;
let run: RunRef;

const git = (...args: string[]): string => execFileSync(
  'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
  { cwd: root, encoding: 'utf-8', stdio: 'pipe' },
);
const write = (name: string, content: string): void => {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.writeFileSync(path.join(root, name), content);
};

beforeEach(async () => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-read-only-')));
  git('init', '-q', '-b', 'main');
  write('src.py', 'one\n');
  git('add', '-A');
  git('commit', '-qm', 'first');
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const transport = new LocalTransport(
    { bin: 'tmux', baseArgs: [] } as never, 'http://hub', host, TaskTempFiles.fromHostEnv(host), toHostProfile(host.platform, host.arch),
  );
  const guard = new ReadOnlyGuard({
    db,
    rows: { get: () => ({ commandId: 'c' }) as StepSessionRow },
    git: new GitDiffService({ getTransport: () => transport } as unknown as TransportFactory),
    serverRepo: { findByName: () => ({ name: 'local', type: 'local' }) as never },
    warn: () => undefined,
  });
  runtime = new FakeStepRuntime();
  runtime.onStart = async (start) => { if (!start.writes) await guard.capture(run, 'local', root); };
  runtime.changes = (rowId) => guard.compare(run, rowId, new AbortController().signal);
  runner = new StepRunner(db, runtime, () => undefined);
  const taskId = new SqliteThreadRepository(db).create({ title: 't', projectId: 1 }).id;
  run = makeStepsRun(db, taskId, [
    step('review', [], { confirm: true }), step('implement', ['review'], { writes: true }), step('check', ['implement']), step('last', ['check']),
  ]);
  await runner.begin(run);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const rowOf = (stepId: string) => db.prepare('SELECT id, state, reason, files FROM run_steps WHERE step_id = ? ORDER BY id DESC').get(stepId) as
  { id: number; state: string; reason: string | null; files: string | null };
const filesOf = (stepId: string) => JSON.parse(rowOf(stepId).files ?? 'null');
const end = (stepId: string) => runner.onEnd(rowOf(stepId).id, done);
const approve = (stepId: string) => runner.decide(
  run, { stepId, attempt: 1, rowIds: [rowOf(stepId).id] }, { type: 'approve' }, randomUUID(),
);

/** The review leaves new files, a person approves them, and a step that writes follows. */
async function approvedLeftovers(): Promise<void> {
  write('cache/a.pyc', 'first build');
  write('.coverage', '1');
  await end('review');
  expect(rowOf('review').state).toBe('confirm');
  await approve('review');
}
const writeStepEnds = () => end('implement');

describe('a file a person approved in a read-only step', { timeout: 60_000 }, () => {
  it('does not stop the run again when it changes after a step that writes, and is still said', async () => {
    await approvedLeftovers();
    await writeStepEnds();
    write('cache/a.pyc', 'second build');
    write('.coverage', '2');
    await end('check');
    expect(rowOf('check')).toMatchObject({ state: 'done', reason: null });
    expect(filesOf('check')).toEqual({ changedAgain: { total: 2, names: ['.coverage', 'cache/a.pyc'] } });
  });

  it('is shown with its names, and any other file still stops the run', async () => {
    await approvedLeftovers();
    await writeStepEnds();
    write('cache/a.pyc', 'second build');
    write('other.log', 'x');
    write('src.py', 'two\n');
    await end('check');
    expect(rowOf('check')).toMatchObject({ state: 'confirm', reason: 'read_only_changed' });
    expect(filesOf('check')).toMatchObject({
      changed: { total: 2, names: ['other.log', 'src.py'], branch: null, head: null, remembered: true },
      changedAgain: { total: 1, names: ['cache/a.pyc'] },
    });
    const waiting = new WaitingSteps(db, () => {});
    expect(waiting.detail(waiting.find(rowOf('check').id)!).partners[0].files).toMatchObject({ changed: { total: 2 } });
  });

  it('stops the run again once git tracks it', async () => {
    await approvedLeftovers();
    git('add', '--', '.coverage');
    git('commit', '-qm', 'track it');
    await writeStepEnds();
    await end('check');
    expect(rowOf('check').state).toBe('done');
    write('.coverage', 'changed');
    await end('last');
    expect(rowOf('last')).toMatchObject({ state: 'confirm', reason: 'read_only_changed' });
  });

  it('stops the run again when a link or a folder is in its place', async () => {
    await approvedLeftovers();
    await writeStepEnds();
    fs.rmSync(path.join(root, '.coverage'));
    write('.coverage/inside', 'x');
    await end('check');
    expect(filesOf('check').changed.names).toEqual(['.coverage/inside']);
  });

  it('stops the run when a file that was committed since is taken out of the index again', async () => {
    await approvedLeftovers();
    git('add', '--', '.coverage');
    git('commit', '-qm', 'track it');
    await writeStepEnds();
    git('rm', '-q', '--cached', '.coverage');
    await end('check');
    expect(rowOf('check')).toMatchObject({ state: 'confirm', reason: 'read_only_changed' });
    expect(filesOf('check').changed.names).toContain('.coverage');
  });

  it('takes a path that was ever committed off the approved files, also when it is untracked again', async () => {
    await approvedLeftovers();
    git('add', '--', '.coverage');
    git('commit', '-qm', 'track it');
    git('rm', '-q', '--cached', '.coverage');
    git('commit', '-qm', 'untrack it');
    await writeStepEnds();
    write('.coverage', 'changed');
    await end('check');
    expect(rowOf('check')).toMatchObject({ state: 'confirm', reason: 'read_only_changed' });
    const stored = db.prepare("SELECT untracked_files AS names FROM run_steps WHERE step_id = 'review'").get() as { names: string };
    expect(JSON.parse(stored.names)).toEqual(['cache/a.pyc']);
  });

  it('is not approved for good inside a repository of its own, whose history is not read', async () => {
    write('inner/tracked.txt', 'x');
    git('-C', 'inner', 'init', '-q');
    git('-C', 'inner', 'add', '-A');
    git('-C', 'inner', 'commit', '-qm', 'inner');
    write('inner/left.log', '1');
    await approvedLeftovers();
    const stored = db.prepare("SELECT untracked_files AS names FROM run_steps WHERE step_id = 'review'").get() as { names: string };
    expect(JSON.parse(stored.names)).not.toContain('inner/left.log');
    await writeStepEnds();
    write('inner/left.log', '2');
    await end('check');
    expect(rowOf('check')).toMatchObject({ state: 'confirm', reason: 'read_only_changed' });
  });

  it('asks nothing of what was in a commit before it was approved', async () => {
    write('.coverage', '0');
    git('add', '--', '.coverage');
    git('commit', '-qm', 'once tracked');
    git('rm', '-q', '.coverage');
    git('commit', '-qm', 'and removed');
    await approvedLeftovers();
    await writeStepEnds();
    write('.coverage', '2');
    await end('check');
    expect(rowOf('check')).toMatchObject({ state: 'done', reason: null });
  });

  it('does not hold where it is not known where the approval was made', async () => {
    await approvedLeftovers();
    db.prepare("UPDATE run_steps SET files = json_remove(files, '$.changed.since') WHERE step_id = 'review'").run();
    await writeStepEnds();
    write('.coverage', '2');
    await end('check');
    expect(rowOf('check')).toMatchObject({ state: 'confirm', reason: 'read_only_changed' });
  });

  it('sees a commit that was taken back after the approval', async () => {
    await approvedLeftovers();
    git('add', '--', '.coverage');
    git('commit', '-qm', 'track it');
    git('reset', '-q', 'HEAD~1');
    await writeStepEnds();
    write('.coverage', '2');
    await end('check');
    expect(rowOf('check')).toMatchObject({ state: 'confirm', reason: 'read_only_changed' });
  });
});
