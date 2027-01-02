import { createHash } from 'crypto';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapAppError } from '../../../app/mapAppError';
import { applyMigrations } from '../../../shared/db/Database';
import type { RunRef } from '../../runs/Run';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { RunEngineUnsupportedError } from '../../runs/runEngine';
import { hashRunSnapshot } from '../snapshot/fingerprint';
import type { SnapshotEvaluateStep, SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { StepRequestOutdatedError } from './errors';
import { SqliteRunStepRepository } from './SqliteRunStepRepository';
import { recoverRuns } from './recovery/recoverRuns';
import { SqliteStepsRunStore } from './SqliteStepsRunStore';
import { StepRunner } from './StepRunner';
import { FakeStepRuntime } from './testing/fakeStepRuntime';
import { evaluate, step, unknownKind } from './testing/snapshotSteps';

const profile = { harness: 'claude' as const, model: null, effort: null, permissionMode: 'bypassPermissions' as const, extraArgs: [], id: 1, rev: 1 };
const done = { outcome: 'done' as const, summary: 'ok', reason: null, choice: null };
const failed = { outcome: 'failed' as const, summary: null, reason: 'broke' };
const question = (questionId: string, text = 'Which?') => ({ outcome: 'question' as const, questionId, question: text });

function snapshotOf(steps: SnapshotStep[]): WorkflowRunSnapshot {
  const used = [...new Set(steps.flatMap((s) => s.profiles))];
  return {
    format: 'steps/1',
    workflow: { name: 'w', layer: 'builtin', version: createHash('sha256').update('w').digest('hex'), label: 'w' },
    steps,
    profiles: Object.fromEntries(used.map((name) => [name, profile])),
    skills: steps.some((s) => s.kind !== 'evaluate') ? { sk: { layer: 'builtin', body: 'Do it', files: [] } } : {},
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

function makeRun(
  steps: SnapshotStep[],
  engine: 'steps' | 'legacy' = 'steps',
  editSnapshot?: (snapshot: WorkflowRunSnapshot) => void,
): RunRef {
  const taskId = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run().lastInsertRowid);
  const run = new SqliteRunRepository(db).current(taskId);
  const snapshot = snapshotOf(steps);
  editSnapshot?.(snapshot);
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

/** The rows of a step's attempt that wait for a person now: what a screen would have shown. */
const shown = (stepId: string, attempt: number) => ({
  stepId,
  attempt,
  rowIds: (db.prepare("SELECT id FROM run_steps WHERE step_id = ? AND attempt = ? AND state = 'confirm' ORDER BY id")
    .all(stepId, attempt) as Array<{ id: number }>).map((r) => r.id),
});

const delivering = (id: number) => (db.prepare('SELECT delivering_answer AS d FROM run_steps WHERE id = ?').get(id) as { d: string | null }).d;

/** A promise a test settles by hand. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

/** The row id of the newest request of a step's partner. */
const idOf = (stepId: string, lane = 0): number =>
  runtime.starts.filter((s) => s.stepId === stepId && s.lane === lane).at(-1)!.stepRowId;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  runtime = new FakeStepRuntime();
  runner = new StepRunner(db, runtime, () => undefined);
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
    expect(runtime.starts[1].previous).toEqual([{ stepId: 'a', lane: 0, lanes: 1, profile: 'p1', summary: 'ok', approvedDespite: null, choice: null }]);
    expect(runtime.releasedAfterStep).toContain(idOf('a'));
    await runner.onEnd(idOf('b'), done);
    await Promise.resolve();
    expect(runtime.releasedAfterStep).toContain(idOf('b'));
    expect(runRow(run).status).toBe('review');
    expect(states()).toEqual(['a#1.0:done', 'b#1.0:done']);
  });

  it('does not wait for a failed release before the next step is started', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    runtime.onRelease = async (rowId) => {
      if (rowId === idOf('a')) throw new Error('could not end idle process');
    };
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('could not end idle process'));
  });

  it('releases a conversation after a person approves a waiting step', async () => {
    const run = makeRun([step('a', [], { confirm: true })]);
    await runner.begin(run);
    const rowId = idOf('a');
    await runner.onEnd(rowId, done);
    expect(rows()[0].state).toBe('confirm');
    expect(runtime.releasedAfterStep).toEqual([]);

    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    await Promise.resolve();
    expect(rows()[0].state).toBe('done');
    expect(runtime.releasedAfterStep).toContain(rowId);
  });

  it('hands what every partner of a step returned to the next one', async () => {
    const run = makeRun([step('a', [], { profiles: ['p1', 'p1'] }), step('b', ['a'])]);
    await runner.begin(run);
    await runner.onEnd(idOf('a', 0), done);
    await runner.onEnd(idOf('a', 1), done);
    expect(runtime.starts.at(-1)!.previous).toMatchObject([{ lane: 0, lanes: 2, profile: 'p1' }, { lane: 1, lanes: 2, profile: 'p1' }]);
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
    await new StepRunner(db, after, () => undefined).begin(run);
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

    await runner.confirm(run, shown('a', 1), { type: 'approve' });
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
    const run = makeRun([unknownKind('a')]);
    await runner.begin(run);
    expect(runtime.starts).toEqual([]);
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'unknown_step_kind' });
    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    expect(runRow(run).status).toBe('review');
  });

  it('holds a previous snapshot whose parallel branches include a writer as a snapshot mismatch', async () => {
    const run = makeRun([
      step('a', [], { confirm: true }),
      step('write', ['a'], { writes: true }),
      step('read', ['a']),
    ]);
    await runner.begin(run);
    expect(states()).toEqual([]);
    expect(runRow(run).status).toBe('phase_review');
    expect(runtime.asked()).toEqual([]);
    expect((db.prepare('SELECT current_phase AS phase FROM runs WHERE id = ?').get(run.runId) as { phase: string }).phase).toBe('snapshot_mismatch');
  });

  it('holds an unknown kind with fields this build cannot read as a snapshot mismatch', async () => {
    const run = makeRun([step('a')], 'steps', (snapshot) => {
      const first = snapshot.steps[0] as unknown as Record<string, unknown>;
      first.kind = 'future';
      first.opaque = true;
    });
    await runner.begin(run);
    expect(states()).toEqual([]);
    expect(runRow(run).status).toBe('phase_review');
    expect((db.prepare('SELECT current_phase AS phase FROM runs WHERE id = ?').get(run.runId) as { phase: string }).phase).toBe('snapshot_mismatch');
  });

  it('takes one confirmation only', async () => {
    const run = makeRun([step('a', [], { confirm: true }), step('b', ['a'])]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    expect(runRow(run).status).toBe('phase_review');
    const screen = shown('a', 1);
    const approve = () => runner.confirm(run, screen, { type: 'approve' });
    await approve();
    const second = await approve().catch((err: unknown) => err);
    expect(mapAppError(second)).toMatchObject({ status: 409, body: { code: 'confirm_outdated' } });
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0']);
  });

  it('does a step again with what the person wrote', async () => {
    const run = makeRun([step('a', [], { confirm: true })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    await runner.confirm(run, shown('a', 1), { type: 'reject', comment: 'shorter' });
    expect(runtime.starts[1]).toMatchObject({ attempt: 2, comment: 'shorter' });
    expect(rows().map((r) => [r.at, r.state, r.comment])).toEqual([['a#1.0', 'cancelled', null], ['a#2.0', 'running', 'shorter']]);
    await expect(runner.confirm(run, shown('a', 1), { type: 'approve' })).rejects.toBeInstanceOf(StepRequestOutdatedError);
  });

  it('asks a person again when a step sent back after its last retry fails once more', async () => {
    const run = makeRun([step('a'), step('b', ['a'], { onFail: 'a', maxRetries: 1 })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('b'), failed);
    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('b'), failed);
    expect(runRow(run).status).toBe('phase_review');

    await runner.confirm(run, shown('b', 2), { type: 'reject', comment: 'once more' });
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

    await runner.confirm(run, shown('b', 1), { type: 'approve' });
    expect(runtime.asked().at(-1)).toBe('a#2.0');
    expect(runtime.starts.at(-1)!.retry).toEqual([{ stepId: 'c', lane: 0, lanes: 1, profile: 'p1', reason: 'broke' }]);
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
    await runner.onEnd(asking, question('q1'));
    expect(runRow(run).status).toBe('waiting_input');
    expect(JSON.parse(runRow(run).questions!)).toEqual([{ stepRowId: asking, questionId: 'q1', text: 'Which?', type: 'text' }]);

    await runner.answer(asking, 'q1', 'the first');
    expect(runtime.answers).toEqual([[asking, 'q1', 'the first']]);
    expect(runRow(run)).toMatchObject({ status: 'running', questions: null });
    expect(states()).toEqual(['a#1.0:running', 'b#1.0:running']);
    await expect(runner.answer(asking, 'q1', 'again')).rejects.toMatchObject({ code: 'answer_outdated' });
  });

  it('leaves an answer that could not be handed over to a person', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), question('q1'));
    runtime.failAnswer = new Error('closed');
    await runner.answer(idOf('a'), 'q1', 'x');
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'answer_failed: closed' });
    // The partner may still be waiting: it must not go on beside a later attempt.
    expect(runtime.cancels).toEqual([idOf('a')]);
    expect(runRow(run).status).toBe('phase_review');
  });

  it('stops the partners at work without waiting for the process behind a confirmation to end', async () => {
    const run = makeRun([step('a', [], { confirm: true }), step('b')]);
    await runner.begin(run);
    const [a, b] = (db.prepare('SELECT id FROM run_steps ORDER BY id').all() as Array<{ id: number }>).map((row) => row.id);
    await runner.onEnd(a, done);
    expect(states()).toEqual(['a#1.0:confirm', 'b#1.0:running']);
    const ending = gate();
    runtime.onRelease = async (rowId) => { if (rowId === a) await ending.wait; };

    const stopped = runner.stop(run);

    await vi.waitFor(() => expect(runtime.cancels).toEqual([b]));
    ending.open();
    await expect(stopped).resolves.toEqual([]);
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
    await expect(runner.confirm(run, shown('c', 1), { type: 'approve' })).rejects.toMatchObject({ code: 'confirm_outdated' });

    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('a'), failed);
    expect(rows()[0]).toMatchObject({ state: 'cancelled', reason: 'stopped_by_user; done', summary: 'ok' });
    expect(runtime.asked()).toEqual(['a#1.0', 'c#1.0']);
    expect(runRow(run).status).toBe('failed');
  });

  it('cancels again a request stopped while it was being handed over', async () => {
    const run = makeRun([step('a')]);
    runtime.onStart = async () => { await runner.stop(run); };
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
    await expect(runner.confirm(run, shown('a', 1), { type: 'approve' })).rejects.toMatchObject({ code: 'snapshot_mismatch' });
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

  it('puts every reason of a step before a person at once, so a second press approves nothing', async () => {
    const run = makeRun([step('a', [], { profiles: ['p1', 'p2'] }), step('b', ['a'])]);
    await runner.begin(run);
    await runner.onEnd(idOf('a', 0), failed);
    await runner.onEnd(idOf('a', 1), { outcome: 'no_report', reason: 'gone' });
    expect(rows().map((r) => [r.state, r.reason])).toEqual([['confirm', 'max_retries: broke'], ['confirm', 'no_report: gone']]);

    const screen = shown('a', 1);
    await runner.confirm(run, screen, { type: 'approve' });
    await expect(runner.confirm(run, screen, { type: 'approve' })).rejects.toMatchObject({ code: 'confirm_outdated' });
    expect(runtime.asked()).toEqual(['a#1.0', 'a#1.1', 'b#1.0']);
  });

  it('refuses a confirmation for other rows than those waiting', async () => {
    const run = makeRun([step('a', [], { profiles: ['p1', 'p2'], confirm: true })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a', 0), done);
    await runner.onEnd(idOf('a', 1), done);
    const screen = shown('a', 1);
    await expect(runner.confirm(run, { ...screen, rowIds: screen.rowIds.slice(0, 1) }, { type: 'approve' }))
      .rejects.toMatchObject({ code: 'confirm_outdated' });
    expect(states()).toEqual(['a#1.0:confirm', 'a#1.1:confirm']);
  });

  it.each(['resolves', 'rejects'])('cancels a request stopped while being handed over, when start %s', async (how) => {
    const run = makeRun([step('a')]);
    runtime.onStart = async () => { await runner.stop(run); };
    if (how === 'rejects') runtime.failStart = () => new Error('late failure');
    await runner.begin(run);
    expect(runtime.cancels).toEqual([idOf('a'), idOf('a')]);
    expect(states()).toEqual(['a#1.0:cancelled']);
  });

  it('cancels a request whose task was deleted while it was being handed over', async () => {
    const run = makeRun([step('a')]);
    runtime.onStart = async () => { db.prepare('DELETE FROM tasks WHERE id = ?').run(run.taskId); };
    runtime.failStart = () => new Error('gone');
    await runner.begin(run);
    expect(runtime.cancels).toEqual([idOf('a')]);
  });

  it('keeps an end that arrives before start has resolved, whatever start then does', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    runtime.onStart = async (s) => { if (s.stepId === 'a') await runner.onEnd(s.stepRowId, done); };
    runtime.failStart = (s) => (s.stepId === 'a' ? new Error('timeout') : null);
    await runner.begin(run);
    expect(states()).toEqual(['a#1.0:done', 'b#1.0:running']);
    expect(runtime.cancels).toEqual([]);
  });

  it('drops a question it has already had answered, and an answer meant for an earlier one', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    const id = idOf('a');
    await runner.onEnd(id, question('q1'));
    await runner.answer(id, 'q1', 'yes');
    await runner.onEnd(id, question('q1'));
    expect(runRow(run)).toMatchObject({ status: 'running', questions: null });

    await runner.onEnd(id, question('q2', 'Sure?'));
    await expect(runner.answer(id, 'q1', 'yes')).rejects.toMatchObject({ code: 'answer_outdated' });
    expect(runtime.answers).toEqual([[id, 'q1', 'yes']]);
    expect(runRow(run).status).toBe('waiting_input');
  });

  it('cancels before it asks a person, and says so when the cancel fails', async () => {
    const run = makeRun([step('a')]);
    runtime.failStart = () => new Error('no terminal');
    const seen: string[] = [];
    runtime.onCancel = async () => { seen.push(...states()); };
    runtime.failCancel = new Error('unreachable');
    await runner.begin(run);
    expect(seen).toEqual(['a#1.0:running']);
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'start_failed: no terminal; cancel_failed: unreachable' });
  });

  it('takes the end that arrives while a request is being given up', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    runtime.failStart = (s) => (s.stepId === 'a' ? new Error('timeout') : null);
    runtime.onCancel = (id) => runner.onEnd(id, done);
    await runner.begin(run);
    expect(states()).toEqual(['a#1.0:done', 'b#1.0:running']);
    expect(rows()[0].reason).toBeNull();
  });

  it('keeps why a request is given up when calling the partner off makes it report that nothing came', async () => {
    const run = makeRun([step('a')]);
    runtime.failStart = () => new Error('no terminal');
    runtime.onCancel = (id) => runner.onEnd(id, { outcome: 'no_report', reason: 'process ended' });
    await runner.begin(run);
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'start_failed: no terminal; no_report: process ended' });
    expect(runRow(run).status).toBe('phase_review');
  });

  it('says why a request is given up while the partner has not been called off yet', async () => {
    const run = makeRun([step('a')]);
    runtime.failStart = () => new Error('no terminal');
    const calling = gate();
    runtime.onCancel = () => calling.wait;
    const begun = runner.begin(run);
    await vi.waitFor(() => expect(runtime.cancels).toHaveLength(1));
    expect(rows()[0]).toMatchObject({ state: 'running', reason: 'start_failed: no terminal' });
    calling.open();
    await begun;
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'start_failed: no terminal' });
  });

  it('calls the partner off even when the reason cannot be written', async () => {
    const run = makeRun([step('a')]);
    runtime.failStart = () => new Error('no terminal');
    db.exec("CREATE TRIGGER full BEFORE UPDATE ON run_steps BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await expect(runner.begin(run)).rejects.toThrow('disk full');
    expect(runtime.cancels).toEqual([idOf('a')]);
  });

  it('does not go on past a partner it could not call off, until that succeeds', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    runtime.failStart = (start) => (start.stepId === 'a' ? new Error('no terminal') : null);
    runtime.failCancel = new Error('unreachable');
    await runner.begin(run);

    await expect(runner.confirm(run, shown('a', 1), { type: 'approve' })).rejects.toMatchObject({ code: 'partner_still_running' });
    expect(states()).toEqual(['a#1.0:confirm']);

    runtime.failCancel = null;
    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    expect(states()).toEqual(['a#1.0:done', 'b#1.0:running']);
  });

  it('keeps a result whose words an earlier report already held', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), { outcome: 'no_report', reason: 'last output: tests; done; exit 0' });
    await runner.onEnd(idOf('a'), done);
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'no_report: last output: tests; done; exit 0; done', summary: 'ok' });
  });

  it.each([null, new Error('closed')])('cancels again when stopped while an answer was being handed over (%s)', async (failure) => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    const id = idOf('a');
    await runner.onEnd(id, question('q1'));
    runtime.onAnswer = async () => { await runner.stop(run); };
    runtime.failAnswer = failure;
    await runner.answer(id, 'q1', 'x');
    expect(runtime.cancels).toEqual([id, id]);
    expect(states()).toEqual(['a#1.0:cancelled']);
  });

  it('adds a result that arrives after giving up and sending back, without changing any state', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), { outcome: 'no_report', reason: 'gone' });
    const first = idOf('a');
    await runner.confirm(run, shown('a', 1), { type: 'reject', comment: 'again' });
    await runner.onEnd(first, done);
    await runner.onEnd(first, done);
    expect(rows()[0]).toMatchObject({ state: 'cancelled', reason: 'no_report: gone; done', summary: 'ok' });
    expect(states()).toEqual(['a#1.0:cancelled', 'a#2.0:running']);

    runtime.failAnswer = new Error('closed');
    const second = idOf('a');
    await runner.onEnd(second, question('q1'));
    await runner.answer(second, 'q1', 'x');
    await runner.onEnd(second, failed);
    expect(rows()[1]).toMatchObject({ state: 'confirm', reason: 'answer_failed: closed; failed: broke' });
    expect(runtime.asked()).toEqual(['a#1.0', 'a#2.0']);
  });

  it('adds a repeated report that came with no result only once', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    const id = idOf('a');
    const report = { outcome: 'error' as const, reason: 'lost; retrying' };
    await runner.onEnd(id, report);
    await runner.onEnd(id, report);
    expect(rows()[0].reason).toBe('error: lost; retrying');
  });

  it('keeps the question and answer until the answer has been handed over', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    const id = idOf('a');
    await runner.onEnd(id, question('q1'));
    const handover = gate();
    runtime.onAnswer = () => handover.wait;
    const answering = runner.answer(id, 'q1', 'yes');
    await vi.waitFor(() => expect(delivering(id)).not.toBeNull());
    expect(JSON.parse(delivering(id)!)).toEqual({ question: 'Which?', answer: 'yes' });
    handover.open();
    await answering;
    expect(delivering(id)).toBeNull();
  });

  it('asks nothing again after the hub went away before asking', async () => {
    const run = makeRun([step('a')]);
    vi.spyOn(SqliteRunStepRepository.prototype, 'get').mockImplementationOnce(() => { throw new Error('hub down'); });
    await expect(runner.begin(run)).rejects.toThrow('hub down');
    await new StepRunner(db, runtime, () => undefined).begin(run);
    expect(runtime.starts).toEqual([]);
    expect(states()).toEqual(['a#1.0:running']);
  });

  it('stays running for a snapshot that does not match while something still works, and keeps the reason', async () => {
    const run = makeRun([step('a'), step('b')]);
    await runner.begin(run);
    db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', '{}', 'x')").run(run.runId);
    const held = () => db.prepare('SELECT status, current_phase AS held FROM runs WHERE id = ?').get(run.runId);
    await runner.onEnd(idOf('a'), done);
    expect(held()).toEqual({ status: 'running', held: 'snapshot_mismatch' });
    await runner.onEnd(idOf('b'), question('q1'));
    expect(held()).toMatchObject({ status: 'waiting_input' });
    await runner.onEnd(idOf('b'), done);
    expect(held()).toEqual({ status: 'phase_review', held: 'snapshot_mismatch' });
  });

  it('calls off the partners of a replaced run on stop, without writing its state', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    db.prepare("INSERT INTO runs (task_id, number, status, started_at) VALUES (?, 2, 'review', datetime('now'))").run(run.taskId);
    await runner.stop(run);
    expect(states()).toEqual(['a#1.0:cancelled']);
    expect(runtime.cancels).toEqual([idOf('a')]);
    expect(runRow(run).status).toBe('running');
  });

  it('keeps no message on a row that no longer runs', async () => {
    const run = makeRun([step('a', [], { profiles: ['p1', 'p2'] })]);
    await runner.begin(run);
    const texts = () => (db.prepare('SELECT command_text AS t FROM run_steps ORDER BY id').all() as Array<{ t: string | null }>).map((r) => r.t);
    for (const lane of [0, 1]) db.prepare("UPDATE run_steps SET command_text = 'x' WHERE id = ?").run(idOf('a', lane));
    await runner.onEnd(idOf('a', 0), done);
    expect(texts()).toEqual([null, 'x']);
    await runner.stop(run);
    expect(texts()).toEqual([null, null]);
  });

  it('refuses a legacy run and writes nothing', async () => {
    const run = makeRun([step('a')], 'legacy');
    const before = runRow(run);
    await expect(runner.begin(run)).rejects.toBeInstanceOf(RunEngineUnsupportedError);
    await expect(runner.stop(run)).rejects.toBeInstanceOf(RunEngineUnsupportedError);
    await expect(runner.confirm(run, shown('a', 1), { type: 'approve' })).rejects.toBeInstanceOf(RunEngineUnsupportedError);
    expect(rows()).toEqual([]);
    expect(runRow(run)).toEqual(before);
    expect(runtime.starts).toEqual([]);
  });
});

describe('StepRunner after a restart of the hub', () => {
  /** A new hub over the same database: a new partner that has asked nothing, and a new runner. */
  function restart(): void {
    runner.close();
    runtime = new FakeStepRuntime();
    runner = new StepRunner(db, runtime, () => undefined);
  }
  const recoverAll = (warn: (message: string) => void = () => {}) => recoverRuns(runner, new SqliteStepsRunStore(db).recoverable(), warn);
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  const rowIds = () => (db.prepare('SELECT id FROM run_steps ORDER BY id').all() as Array<{ id: number }>).map((row) => row.id);
  const setOn = (column: 'state' | 'reason' | 'session_id', value: string | number) => {
    for (const id of rowIds()) db.prepare(`UPDATE run_steps SET ${column} = ? WHERE id = ?`).run(value, id);
  };

  it('asks a row without a conversation again, once, with what it was first asked with', async () => {
    const run = makeRun([step('a'), step('b', ['a'], { onFail: 'a', maxRetries: 1 })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('b'), failed);
    const asked = runtime.starts.at(-1)!;
    expect(asked.retry).toHaveLength(1);
    restart();
    // As the real partner does: what it was asked has a conversation from then on.
    runtime.onStart = async (start) => { runtime.facts.set(start.stepRowId, { sessionId: 1, commandId: 'c', recorded: true }); };
    await Promise.all([recoverAll(), recoverAll()]);
    await recoverAll();
    await settled();
    expect(runtime.starts).toEqual([asked]);
    expect(rows()).toHaveLength(3);
  });

  it('keeps what a person wrote when sending the step back', async () => {
    const run = makeRun([step('a', [], { confirm: true })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    await runner.confirm(run, shown('a', 1), { type: 'reject', comment: 'again' });
    restart();
    await recoverAll();
    await settled();
    expect(runtime.starts[0]).toMatchObject({ attempt: 2, comment: 'again', retry: [] });
  });

  it('asks nothing again that is still being asked', async () => {
    const run = makeRun([step('a')]);
    const held = gate();
    runtime.onStart = () => held.wait;
    const beginning = runner.begin(run);
    await settled();
    await recoverAll();
    await settled();
    expect(runtime.asked()).toEqual(['a#1.0']);
    held.open();
    await beginning;
  });

  it('goes on with a run whose rows are all done and whose next step has none', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    await runner.begin(run);
    setOn('state', 'done');
    restart();
    await recoverAll();
    await settled();
    expect(runtime.asked()).toEqual(['b#1.0']);
    expect(runRow(run).status).toBe('running');
  });

  it('gives up a row that was being given up', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    setOn('reason', 'start_failed: no');
    restart();
    await recoverAll();
    await vi.waitFor(() => expect(states()).toEqual(['a#1.0:confirm']));
    expect(runtime.cancels).toEqual(rowIds());
    expect(runRow(run).status).toBe('phase_review');
  });

  it('makes no new request from a snapshot that cannot be trusted', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    // A later snapshot that does not match its fingerprint: none is ever rewritten.
    db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', '{}', 'x')").run(run.runId);
    restart();
    await recoverAll();
    await vi.waitFor(() => expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'snapshot_mismatch' }));
    expect(runtime.starts).toEqual([]);
  });

  it('leaves a run that cannot be taken up to a person, and takes up the others', async () => {
    const broken = makeRun([step('a')]);
    await runner.begin(broken);
    const [brokenRow] = rowIds();
    const other = makeRun([step('a')]);
    await runner.begin(other);
    restart();
    const inspect = runtime.inspect.bind(runtime);
    runtime.inspect = (rowId) => {
      if (rowId === brokenRow) throw new Error('unreadable');
      return inspect(rowId);
    };
    const warnings: string[] = [];
    await recoverAll((message) => warnings.push(message));
    expect(warnings[0]).toContain('could not be taken up: unreadable');
    await vi.waitFor(() => expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'recovery_failed: unreadable' }));
    expect(runtime.starts.map((start) => start.runId)).toEqual([other.runId]);
  });

  it('leaves a row to a person when its message cannot be sent again', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    restart();
    runtime.facts.set(rowIds()[0], { sessionId: 1, commandId: 'c', hasText: true });
    runtime.failResume = new Error('archived');
    await recoverAll();
    await vi.waitFor(() => expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'resume_failed: archived' }));
    expect(runRow(run).status).toBe('phase_review');
  });

  it('stops the conversation of a stopped run that is still at work', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    await runner.stop(run);
    restart();
    runtime.facts.set(rowIds()[0], { sessionId: null, busy: true });
    await recoverAll();
    await settled();
    expect(runtime.cancels).toEqual([]);
    const session = db.prepare(`INSERT INTO sessions (number, project_id, server_name, harness, harness_session_id, cwd, permission_mode)
      VALUES (1, 1, 'local', 'claude', 'h', '/w', 'default')`).run();
    setOn('session_id', Number(session.lastInsertRowid));
    await recoverAll();
    await settled();
    expect(runtime.cancels).toEqual(rowIds());
  });

  it('marks an answer as handed over whose message the conversation has', async () => {
    const run = makeRun([step('a')]);
    await runner.begin(run);
    const [id] = rowIds();
    db.prepare("UPDATE run_steps SET answered_question_id = 'q1', delivering_answer = ? WHERE id = ?").run(JSON.stringify({ answer: 'blue' }), id);
    restart();
    runtime.facts.set(id, { sessionId: 1, commandId: 'c', recorded: true, answer: 'blue' });
    await recoverAll();
    await vi.waitFor(() => expect(delivering(id)).toBeNull());
    expect(runtime.resumes).toEqual([[id, { told: null, requestId: null, answer: null }]]);
    expect(runtime.answers).toEqual([]);
    expect(runRow(run).status).toBe('running');
  });

  it('does not look at a legacy run', () => {
    makeRun([step('a')], 'legacy');
    expect(new SqliteStepsRunStore(db).recoverable()).toEqual([]);
  });

  it('writes and calls off nothing once closed, whatever fails because the hub stops', async () => {
    const run = makeRun([step('a')]);
    const held = gate();
    runtime.onStart = () => held.wait;
    runtime.failStart = () => new Error('the hub is stopping');
    const beginning = runner.begin(run);
    await settled();
    runner.close();
    held.open();
    await beginning;
    expect(rows()[0]).toMatchObject({ state: 'running', reason: null });
    expect(runtime.cancels).toEqual([]);
  });
});

describe('StepRunner: evaluate', () => {
  const answered = (choice: string | null) => ({ ...done, choice });
  const routes = (more: Partial<SnapshotEvaluateStep> = {}): SnapshotStep[] => [
    evaluate('size', ['small', 'large'], [], more),
    step('small', ['size'], { when: { size: 'small' } }),
    step('large', ['size'], { when: { size: 'large' } }),
  ];
  const choiceOf = (): string | null => (db.prepare("SELECT choice FROM run_steps WHERE step_id = 'size' ORDER BY id DESC")
    .get() as { choice: string | null }).choice;
  const refusalOf = async (work: Promise<void>): Promise<string> => work.then(
    () => 'taken',
    (err: unknown) => (err as StepRequestOutdatedError).code,
  );

  it('asks a new conversation that writes nothing, and starts the route of its answer only', async () => {
    const run = makeRun(routes());
    await runner.begin(run);
    expect(runtime.starts[0]).toMatchObject({ choices: ['small', 'large'], writes: false, conversation: 'new', verify: null, lanes: 1 });
    expect(runtime.starts[0].skill).toMatchObject({ name: 'evaluate', files: [] });
    expect(runtime.starts[0].skill.body).toContain('Which?');

    await runner.onEnd(idOf('size'), answered('large'));
    expect(choiceOf()).toBe('large');
    expect(runtime.asked()).toEqual(['size#1.0', 'large#1.0']);
    expect(runtime.starts[1].previous).toMatchObject([{ stepId: 'size', choice: 'large' }]);
    await runner.onEnd(idOf('large'), done);
    expect(runRow(run).status).toBe('review');
    expect(states()).toEqual(['size#1.0:done', 'large#1.0:done']);
  });

  it('does not ask the evaluation again after a restart, and starts the same route once', async () => {
    const run = makeRun(routes());
    await runner.begin(run);
    await runner.onEnd(idOf('size'), answered('small'));
    const after = new FakeStepRuntime();
    await new StepRunner(db, after, () => undefined).begin(run);
    expect(after.starts).toEqual([]);
    expect(states()).toEqual(['size#1.0:done', 'small#1.0:running']);
  });

  it.each([null, 'huge'])('leaves an end with the answer %s to a person', async (choice) => {
    const run = makeRun(routes());
    await runner.begin(run);
    await runner.onEnd(idOf('size'), answered(choice));
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: 'invalid_choice' });
    expect(runtime.asked()).toEqual(['size#1.0']);
  });

  it.each([
    ['nothing was reported', { outcome: 'no_report' as const, reason: 'gone' }],
    ['it could not choose', failed],
  ])('is not approved without an answer when %s, and only once with one', async (_name, end) => {
    const run = makeRun(routes());
    await runner.begin(run);
    await runner.onEnd(idOf('size'), end);
    const target = shown('size', 1);
    expect(await refusalOf(runner.confirm(run, target, { type: 'approve' }))).toBe('choice_required');
    expect(await refusalOf(runner.confirm(run, target, { type: 'approve', choice: 'huge' }))).toBe('invalid_choice');
    expect(states()).toEqual(['size#1.0:confirm']);
    expect(choiceOf()).toBeNull();

    await runner.confirm(run, target, { type: 'approve', choice: 'large' });
    expect(await refusalOf(runner.confirm(run, target, { type: 'approve', choice: 'small' }))).toBe('confirm_outdated');
    expect(choiceOf()).toBe('large');
    expect(runtime.asked()).toEqual(['size#1.0', 'large#1.0']);
  });

  it.each([[undefined, 'small'], ['large', 'large']])('approves a confirmed evaluation with %s as %s', async (choice, taken) => {
    const run = makeRun(routes({ confirm: true }));
    await runner.begin(run);
    await runner.onEnd(idOf('size'), answered('small'));
    expect(runtime.asked()).toEqual(['size#1.0']);
    await runner.confirm(run, shown('size', 1), { type: 'approve', choice });
    expect(choiceOf()).toBe(taken);
    expect(runtime.asked()).toEqual(['size#1.0', `${taken}#1.0`]);
  });

  it('asks a sent-back evaluation again', async () => {
    const run = makeRun(routes({ confirm: true }));
    await runner.begin(run);
    await runner.onEnd(idOf('size'), answered('small'));
    await runner.confirm(run, shown('size', 1), { type: 'reject', comment: 'look again' });
    expect(runtime.asked()).toEqual(['size#1.0', 'size#2.0']);
    expect(runtime.starts[1].comment).toBe('look again');
  });

  it('goes back on an evaluation that could not choose', async () => {
    const run = makeRun([step('a'), evaluate('size', ['x', 'y'], ['a'], { onFail: 'a', maxRetries: 1 })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    await runner.onEnd(idOf('size'), failed);
    expect(runtime.asked()).toEqual(['a#1.0', 'size#1.0', 'a#2.0']);
  });

  it('takes no choice for a step that is not an evaluation', async () => {
    const run = makeRun([step('a', [], { confirm: true })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    expect(await refusalOf(runner.confirm(run, shown('a', 1), { type: 'approve', choice: 'x' }))).toBe('invalid_choice');
    expect(states()).toEqual(['a#1.0:confirm']);
  });

  it('does not approve a given-up row with an answer that arrived afterwards', async () => {
    const run = makeRun(routes());
    runtime.failStart = () => new Error('gone');
    await runner.begin(run);
    const target = shown('size', 1);
    await runner.onEnd(idOf('size'), answered('large'));
    expect(choiceOf()).toBeNull();
    expect(await refusalOf(runner.confirm(run, target, { type: 'approve' }))).toBe('choice_required');
  });

  it('only records an answer that arrives after the run was stopped', async () => {
    const run = makeRun(routes());
    await runner.begin(run);
    await runner.stop(run);
    await runner.onEnd(idOf('size'), answered('large'));
    expect(choiceOf()).toBe('large');
    expect(runtime.asked()).toEqual(['size#1.0']);
    expect(states()).toEqual(['size#1.0:cancelled']);
  });
});

describe('StepRunner: a read-only step that changed files', () => {
  const CHANGED = '書かないステップがファイルを変えた: a.ts';
  const changed = (): void => { runtime.changes = async () => ({ reason: CHANGED, files: {}, untracked: null }); };
  const baseline = (run: RunRef) => (db.prepare('SELECT read_only_baseline AS b FROM runs WHERE id = ?').get(run.runId) as { b: string | null }).b;
  const TAKEN = { serverName: 'local', cwd: '/w', state: { head: null, branch: 'main', files: {} }, flagged: [] };
  const take = (run: RunRef) => db.prepare('UPDATE runs SET read_only_baseline = ? WHERE id = ?').run(JSON.stringify(TAKEN), run.runId);
  const flagged = (run: RunRef): number[] | null => (baseline(run) === null ? null : (JSON.parse(baseline(run)!) as { flagged: number[] }).flagged);

  it('waits for a person, who lets the run go on with the change', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    await runner.begin(run);
    take(run);
    changed();
    await runner.onEnd(idOf('a'), done);
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: CHANGED, summary: 'ok' });
    expect(runRow(run).status).toBe('phase_review');
    expect(runtime.asked()).toEqual(['a#1.0']);
    expect(flagged(run)).toEqual([idOf('a')]);

    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    expect(baseline(run)).toBeNull();
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0']);
    expect(rows()[0]).toMatchObject({ state: 'done', reason: CHANGED });
  });

  it('is compared with the same state again when the person sends it back', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    await runner.begin(run);
    const firstAttempt = idOf('a');
    take(run);
    changed();
    await runner.onEnd(firstAttempt, done);
    expect(runtime.releasedAfterStep).toEqual([]);
    await runner.confirm(run, shown('a', 1), { type: 'reject', comment: 'undo' });
    await Promise.resolve();
    expect(runtime.releasedAfterStep).toContain(firstAttempt);
    expect(runtime.asked()).toEqual(['a#1.0', 'a#2.0']);
    expect(flagged(run)).toHaveLength(1);

    // Put back: nothing differs, and the run goes on.
    runtime.changes = async () => null;
    await runner.onEnd(idOf('a'), done);
    expect(flagged(run)).toEqual([]);
    expect(runtime.asked()).toEqual(['a#1.0', 'a#2.0', 'b#1.0']);
  });

  it('keeps the state for the next step where nobody was asked, and takes it anew after a person decided', async () => {
    const run = makeRun([step('a'), step('b', ['a'], { confirm: true }), step('c', ['b'])]);
    await runner.begin(run);
    take(run);
    await runner.onEnd(idOf('a'), done);
    expect(baseline(run)).not.toBeNull();
    await runner.onEnd(idOf('b'), done);
    await runner.confirm(run, shown('b', 1), { type: 'approve' });
    expect(baseline(run)).toBeNull();
  });

  it('takes it anew once a step that writes starts', async () => {
    const run = makeRun([step('a', [], { confirm: true }), step('b', ['a'], { writes: true })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    take(run);
    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    expect(baseline(run)).toBeNull();
  });

  it('keeps the state while another row than the one that found the change is approved', async () => {
    const run = makeRun([step('a', [], { confirm: true }), step('b')]);
    await runner.begin(run);
    take(run);
    await runner.onEnd(idOf('a'), done);
    changed();
    await runner.onEnd(idOf('b'), done);
    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    expect(flagged(run)).toEqual([idOf('b')]);
  });

  it('compares a step still running with what is there when a change is approved', async () => {
    const run = makeRun([step('a'), step('b', [], { confirm: true }), step('c', ['b'])]);
    await runner.begin(run);
    take(run);
    await runner.onEnd(idOf('b'), done);
    changed();
    await runner.onEnd(idOf('a'), done);
    await runner.confirm(run, shown('b', 1), { type: 'approve' });
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0', 'c#1.0']);
    runtime.now = { head: 'approved', branch: 'main', files: {} };
    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    expect(JSON.parse(baseline(run)!)).toMatchObject({ state: { head: 'approved' }, flagged: [] });
  });

  it('keeps the state while another row that found the change still waits', async () => {
    const run = makeRun([step('a'), step('b', [], { confirm: true }), step('c', ['b'])]);
    await runner.begin(run);
    take(run);
    await runner.onEnd(idOf('b'), done);
    changed();
    await runner.onEnd(idOf('a'), done);
    await runner.confirm(run, shown('b', 1), { type: 'approve' });
    await runner.onEnd(idOf('c'), done);
    expect(flagged(run)).toEqual([idOf('a'), idOf('c')]);
    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    expect(flagged(run)).toEqual([idOf('a'), idOf('c')]);
  });

  it('is stopped without waiting for a comparison under way, and nothing follows from the end', async () => {
    const run = makeRun([step('a'), step('b', ['a'])]);
    await runner.begin(run);
    let signal: AbortSignal | null = null;
    runtime.changes = () => new Promise(() => undefined);
    const spy = vi.spyOn(runtime, 'treeChanges');
    spy.mockImplementation((_run, _row, calledOff) => { signal = calledOff; return new Promise(() => undefined); });
    const ended = runner.onEnd(idOf('a'), done);
    await vi.waitFor(() => expect(signal).not.toBeNull());
    await runner.stop(run);
    await ended;
    expect(signal!.aborted).toBe(true);
    expect(states()).toEqual(['a#1.0:cancelled']);
    expect(runtime.asked()).toEqual(['a#1.0']);
  });

  it('does not go back on a failure before a person has decided', async () => {
    const run = makeRun([step('a'), step('b', ['a'], { onFail: 'a', maxRetries: 1 })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), done);
    changed();
    await runner.onEnd(idOf('b'), failed);
    expect(rows()[1]).toMatchObject({ state: 'confirm', reason: `${CHANGED}; broke` });
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0']);
  });

  it('keeps the answer of an evaluation for the approval', async () => {
    const run = makeRun([evaluate('a', ['yes', 'no'])]);
    await runner.begin(run);
    changed();
    await runner.onEnd(idOf('a'), { ...done, choice: 'yes' });
    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    expect(runRow(run).status).toBe('review');
  });

  it('compares once for partners beside each other, at the end of the last', async () => {
    const run = makeRun([step('a', [], { profiles: ['p1', 'p2'] })]);
    await runner.begin(run);
    take(run);
    changed();
    await runner.onEnd(idOf('a', 0), done);
    expect(runtime.compared).toEqual([]);
    expect(flagged(run)).toEqual([]);
    await runner.onEnd(idOf('a', 1), done);
    expect(runtime.compared).toEqual([idOf('a', 1)]);
    expect(states()).toEqual(['a#1.0:done', 'a#1.1:confirm']);
  });

  it('compares once when two partners end at the same time', async () => {
    const run = makeRun([step('a', [], { profiles: ['p1', 'p2'] }), step('b', ['a'])]);
    await runner.begin(run);
    changed();
    await Promise.all([runner.onEnd(idOf('a', 0), done), runner.onEnd(idOf('a', 1), done)]);
    expect(runtime.compared).toHaveLength(1);
    expect(runtime.asked()).toEqual(['a#1.0', 'a#1.1']);
  });

  it('compares a row that is given up', async () => {
    const run = makeRun([step('a')]);
    changed();
    runtime.failStart = () => new Error('no terminal');
    await runner.begin(run);
    expect(rows()[0]).toMatchObject({ state: 'confirm', reason: `${CHANGED}; start_failed: no terminal` });
  });

  it('does not compare for a question, nor for a step that writes', async () => {
    const run = makeRun([step('a', [], { confirm: true }), step('b', ['a'], { writes: true })]);
    await runner.begin(run);
    await runner.onEnd(idOf('a'), question('q1'));
    expect(runtime.compared).toEqual([]);
    await runner.onEnd(idOf('a'), done);
    await runner.confirm(run, shown('a', 1), { type: 'approve' });
    changed();
    await runner.onEnd(idOf('b'), done);
    expect(runtime.compared).toEqual([idOf('a')]);
    expect(runRow(run).status).toBe('review');
  });
});
