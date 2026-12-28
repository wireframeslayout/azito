import { createHash } from 'crypto';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapAppError } from '../../../app/mapAppError';
import { applyMigrations } from '../../../shared/db/Database';
import type { RunRef } from '../../runs/Run';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { RunEngineUnsupportedError } from '../../runs/runEngine';
import { hashRunSnapshot } from '../snapshot/fingerprint';
import type { SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { StepRequestOutdatedError } from './errors';
import { StepRunner } from './StepRunner';
import { FakeStepRuntime } from './testing/fakeStepRuntime';
import { step } from './testing/snapshotSteps';

const profile = { harness: 'claude' as const, model: null, effort: null, permissionMode: 'bypassPermissions' as const, extraArgs: [], id: 1, rev: 1 };
const done = { outcome: 'done' as const, summary: 'ok', reason: null };
const failed = { outcome: 'failed' as const, summary: null, reason: 'broke' };

function snapshotOf(steps: SnapshotStep[]): WorkflowRunSnapshot {
  const used = [...new Set(steps.flatMap((s) => s.profiles))];
  return {
    format: 'steps/1',
    workflow: { name: 'w', layer: 'builtin', version: createHash('sha256').update('w').digest('hex'), label: 'w' },
    steps,
    profiles: Object.fromEntries(used.map((name) => [name, profile])),
    skills: { sk: { layer: 'builtin', body: 'Do it', files: [] } },
    modules: {},
    target: {
      server: {
        name: 'local', workingDirectory: '/work', branch: 'main', type: 'local', host: null, agentPort: null, sshHost: null,
        isolationIntent: false, distributeCode: false, distributionRepositoryId: null,
      },
      branches: { base: 'main', target: 'main', work: 'task/1' },
      task: { title: 't', description: '', workingDirectory: null, skipPr: false, selfReviewMaxAttempts: null },
      project: { sidekickPrompt: null },
      repository: null,
      secrets: { namesDigest: 'a'.repeat(64) },
    },
  };
}

let db: Database.Database;
let runtime: FakeStepRuntime;
let runner: StepRunner;

function makeRun(steps: SnapshotStep[], engine: 'steps' | 'legacy' = 'steps'): RunRef {
  const taskId = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run().lastInsertRowid);
  const run = new SqliteRunRepository(db).current(taskId);
  const snapshot = snapshotOf(steps);
  db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', ?, ?)")
    .run(run.runId, JSON.stringify(snapshot), hashRunSnapshot(snapshot));
  db.prepare('UPDATE runs SET engine = ? WHERE id = ?').run(engine, run.runId);
  return run;
}

const runRow = (run: RunRef) => db.prepare('SELECT status, pending_questions AS questions, started_at AS startedAt FROM runs WHERE id = ?')
  .get(run.runId) as { status: string; questions: string | null; startedAt: string | null };

const rows = () => db.prepare(
  'SELECT step_id || \'#\' || attempt || \'.\' || lane AS at, state, reason, summary, comment, caused_by AS causedBy FROM run_steps ORDER BY id',
).all() as Array<{ at: string; state: string; reason: string | null; summary: string | null; comment: string | null; causedBy: number | null }>;

const states = () => rows().map((r) => `${r.at}:${r.state}`);

/** The row id of the newest request of a step's partner. */
const idOf = (stepId: string, lane = 0): number =>
  runtime.starts.filter((s) => s.stepId === stepId && s.lane === lane).at(-1)!.stepRowId;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  runtime = new FakeStepRuntime();
  runner = new StepRunner(db, runtime);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('StepRunner', () => {
  it('runs one step after the other and ends the run for review', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    await runner.begin(run);
    expect(runtime.asked()).toEqual(['a#1.0']);
    expect(runRow(run)).toMatchObject({ status: 'running' });
    expect(runtime.starts[0]).toMatchObject({ taskId: run.taskId, skill: { name: 'sk', body: 'Do it' }, profile: { name: 'p1' }, previous: [] });

    await runner.onEnd(idOf('a'), done);
    expect(runtime.starts[1].previous).toEqual([{ stepId: 'a', lane: 0, profile: 'p1', summary: 'ok', approvedDespite: null }]);
    await runner.onEnd(idOf('b'), done);
    expect(runRow(run).status).toBe('review');
    expect(states()).toEqual(['a#1.0:done', 'b#1.0:done']);
  });

  it('does nothing for the same end twice', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('a'), failed);
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0']);
    expect(states()).toEqual(['a#1.0:done', 'b#1.0:running']);
  });

  it('starts the next step once when two partners end at the same time', async () => {
    const run = makeRun([step('a', [], { profiles: ['p1', 'p2'] }), step('b', ['a'])]);
    await runner.begin(run);
    await Promise.all([runner.onEnd(idOf('a', 0), done), runner.onEnd(idOf('a', 1), done)]);
    expect(runtime.asked()).toEqual(['a#1.0', 'a#1.1', 'b#1.0']);
  });

  it('asks nothing again after the hub went away, before or after asking', async () => {
    const run = makeRun([step('a')]);
    runtime.onStart = () => new Promise(() => undefined);
    void runner.begin(run);
    await vi.waitFor(() => expect(runtime.starts).toHaveLength(1));

    const after = new FakeStepRuntime();
    await new StepRunner(db, after).begin(run);
    expect(after.starts).toEqual([]);
    expect(states()).toEqual(['a#1.0:running']);
  });

  it('leaves a request that could not be handed over to a person, and the run goes on after approval', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    runtime.failStart = (s) => (s.stepId === 'a' ? new Error('no terminal') : null);
    await runner.begin(run);
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'start_failed: no terminal' });
    expect(runRow(run).status).toBe('phase_review');
    expect(runRow(run).startedAt).not.toBeNull();

    await runner.confirm(run, { stepId: 'a', attempt: 1 }, { type: 'approve' });
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0']);
    expect(rows()[0]).toMatchObject({ state: 'done', reason: 'start_failed: no terminal' });
    expect(runtime.starts[1].previous[0].approvedDespite).toBe('start_failed: no terminal');
  });

  it.each(['no_report', 'error'] as const)('asks a person about an end that is %s', async (outcome) => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), { outcome, reason: 'gone' });
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: `${outcome}: gone` });
    expect(runRow(run).status).toBe('phase_review');
  });

  it('holds a kind it does not know for a person', async () => {
    const run = makeRun([step('a', [], { kind: 'evaluate' })]);
    await runner.begin(run);
    expect(runtime.starts).toEqual([]);
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'unknown_step_kind' });
    await runner.confirm(run, { stepId: 'a', attempt: 1 }, { type: 'approve' });
    expect(runRow(run).status).toBe('review');
  });

  it('takes one confirmation only', async () => {
    const run = makeRun([step('a', [], { confirm: true }), step('b', ['a'])]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    expect(runRow(run).status).toBe('phase_review');
    const approve = () => runner.confirm(run, { stepId: 'a', attempt: 1 }, { type: 'approve' });
    await approve();
    const second = await approve().catch((err: unknown) => err);
    expect(mapAppError(second)).toMatchObject({ status: 409, body: { code: 'confirm_outdated' } });
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0']);
  });

  it('does a step again with what the person wrote', async () => {
    const run = makeRun([step('a', [], { confirm: true })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    await runner.confirm(run, { stepId: 'a', attempt: 1 }, { type: 'reject', comment: 'shorter' });
    expect(runtime.starts[1]).toMatchObject({ attempt: 2, comment: 'shorter' });
    expect(rows().map((r) => [r.at, r.state, r.comment])).toEqual([['a#1.0', 'cancelled', null], ['a#2.0', 'running', 'shorter']]);
    await expect(runner.confirm(run, { stepId: 'a', attempt: 1 }, { type: 'approve' })).rejects.toBeInstanceOf(StepRequestOutdatedError);
  });

  it('asks a person again when a step sent back after its last retry fails once more', async () => {
    const run = makeRun([step('a'), step('b', ['a'], { onFail: 'a', maxRetries: 1 })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('b'), failed);
    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('b'), failed);
    expect(runRow(run).status).toBe('phase_review');

    await runner.confirm(run, { stepId: 'b', attempt: 2 }, { type: 'reject', comment: 'once more' });
    await runner.onEnd(idOf('b'), failed);
    expect(rows().at(-1)).toMatchObject({ at: 'b#3.0', state: 'confirm', reason: 'max_retries: broke' });
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0', 'a#2.0', 'b#2.0', 'b#3.0']);
  });

  it('keeps a confirmation while a parallel step fails, and goes back once both are settled', async () => {
    const run = makeRun([
      step('a'), step('b', ['a'], { confirm: true }), step('c', ['a'], { onFail: 'a', maxRetries: 1 }),
    ]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('b'), done);
    await runner.onEnd(idOf('c'), failed);
    expect(states()).toEqual(['a#1.0:done', 'b#1.0:confirm', 'c#1.0:failed']);
    expect(runRow(run).status).toBe('phase_review');

    await runner.confirm(run, { stepId: 'b', attempt: 1 }, { type: 'approve' });
    expect(runtime.asked().at(-1)).toBe('a#2.0');
    expect(runtime.starts.at(-1)!.retry).toEqual([{ stepId: 'c', lane: 0, reason: 'broke' }]);
    expect(rows().at(-1)).toMatchObject({ at: 'a#2.0', causedBy: idOf('c'), comment: null });
  });

  it('keeps the other failures of one going back on the new row', async () => {
    const run = makeRun([step('a'), step('b', ['a'], { profiles: ['p1', 'p2'], onFail: 'a', maxRetries: 1 })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    const [first, second] = [idOf('b', 0), idOf('b', 1)];
    await runner.onEnd(second, failed);
    await runner.onEnd(first, failed);
    expect(rows().at(-1)).toMatchObject({ at: 'a#2.0', causedBy: first, comment: `also_caused_by: ${second}` });
    expect(runtime.starts.at(-1)!.retry).toHaveLength(2);
  });

  it('waits for an answer and hands it to the same row', async () => {
    const run = makeRun([step('a'), step('b')]);
    await runner.begin(run);
    const asking = idOf('a');
    await runner.onEnd(asking, { outcome: 'question', question: 'Which?' });
    expect(runRow(run).status).toBe('waiting_input');
    expect(JSON.parse(runRow(run).questions!)).toEqual([{ stepRowId: asking, text: 'Which?', type: 'text' }]);

    await runner.answer(asking, 'the first');
    expect(runtime.answers).toEqual([[asking, 'the first']]);
    expect(runRow(run)).toMatchObject({ status: 'running', questions: null });
    expect(states()).toEqual(['a#1.0:running', 'b#1.0:running']);
    await expect(runner.answer(asking, 'again')).rejects.toMatchObject({ code: 'answer_outdated' });
  });

  it('leaves an answer that could not be handed over to a person', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), { outcome: 'question', question: 'Which?' });
    runtime.failAnswer = new Error('closed');
    await runner.answer(idOf('a'), 'x');
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'answer_failed: closed' });
    // The partner may still be waiting: it must not go on beside a later attempt.
    expect(runtime.cancels).toEqual([idOf('a')]);
    expect(runRow(run).status).toBe('phase_review');
  });

  it('stops: what waits is cancelled, a later end is only kept, and nothing follows', async () => {
    const run = makeRun([step('a'), step('b', ['a']), step('c', [], { confirm: true })]);
    await runner.begin(run);
    await runner.onEnd(idOf('c'), done);
    await runner.stop(run);
    await runner.stop(run);
    expect(states()).toEqual(['a#1.0:cancelled', 'c#1.0:cancelled']);
    expect(runRow(run).status).toBe('failed');
    expect(runtime.cancels).toEqual([idOf('a')]);
    await expect(runner.confirm(run, { stepId: 'c', attempt: 1 }, { type: 'approve' })).rejects.toMatchObject({ code: 'confirm_outdated' });

    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('a'), failed);
    expect(rows()[0]).toMatchObject({ state: 'cancelled', reason: 'stopped_by_user; done', summary: 'ok' });
    expect(runtime.asked()).toEqual(['a#1.0', 'c#1.0']);
    expect(runRow(run).status).toBe('failed');
  });

  it('cancels again a request stopped while it was being handed over', async () => {
    const run = makeRun([step('a')]);
    runtime.onStart = () => runner.stop(run);
    await runner.begin(run);
    expect(runtime.cancels).toEqual([idOf('a'), idOf('a')]);
  });

  it('only keeps the result for a run a later one has replaced', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    await runner.begin(run);
    db.prepare("INSERT INTO runs (task_id, number, status, started_at) VALUES (?, 2, 'review', datetime('now'))").run(run.taskId);
    await runner.onEnd(idOf('a'), done);
    expect(states()).toEqual(['a#1.0:done']);
    expect(runRow(run).status).toBe('running');
    expect(runtime.asked()).toEqual(['a#1.0']);
  });

  it('asks nothing for a snapshot that does not match its fingerprint', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    await runner.begin(run);
    db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', '{}', 'x')").run(run.runId);
    await runner.onEnd(idOf('a'), done);
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'snapshot_mismatch', summary: 'ok' });
    expect(runRow(run).status).toBe('phase_review');
    await expect(runner.confirm(run, { stepId: 'a', attempt: 1 }, { type: 'approve' })).rejects.toMatchObject({ code: 'snapshot_mismatch' });
    expect(runtime.asked()).toEqual(['a#1.0']);
  });

  it('records nothing and asks nothing when writing fails, and asks once when the end comes again', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    await runner.begin(run);
    db.exec("CREATE TRIGGER no_b BEFORE INSERT ON run_steps WHEN NEW.step_id = 'b' BEGIN SELECT RAISE(ABORT, 'disk'); END");
    await expect(runner.onEnd(idOf('a'), done)).rejects.toThrow('disk');
    expect(states()).toEqual(['a#1.0:running']);
    expect(runtime.asked()).toEqual(['a#1.0']);

    db.exec('DROP TRIGGER no_b');
    await runner.onEnd(idOf('a'), done);
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0']);
  });

  it('refuses a legacy run and writes nothing', async () => {
    const run = makeRun([step('a')], 'legacy');
    const before = runRow(run);
    await expect(runner.begin(run)).rejects.toBeInstanceOf(RunEngineUnsupportedError);
    await expect(runner.stop(run)).rejects.toBeInstanceOf(RunEngineUnsupportedError);
    await expect(runner.confirm(run, { stepId: 'a', attempt: 1 }, { type: 'approve' })).rejects.toBeInstanceOf(RunEngineUnsupportedError);
    expect(rows()).toEqual([]);
    expect(runRow(run)).toEqual(before);
    expect(runtime.starts).toEqual([]);
  });
});
