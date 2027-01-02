// A step that pushes is done only once the hub has looked: told once, then a person; looked at again; stopped; restarted.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import type { RunRef } from '../../runs/Run';
import { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { recoverRuns } from './recovery/recoverRuns';
import type { PushVerdict } from './pushVerdict';
import { SqliteRunStepRepository } from './SqliteRunStepRepository';
import { SqliteStepsRunStore } from './SqliteStepsRunStore';
import { StepRunner } from './StepRunner';
import { FakeStepRuntime } from './testing/fakeStepRuntime';
import { step } from './testing/snapshotSteps';
import { makeStepsRun } from './testing/stepRunFixture';
import { WaitingSteps } from './waitingSteps';

const done = { outcome: 'done' as const, summary: 'pushed', reason: null, choice: null };
const verified: PushVerdict = { type: 'verified', prUrl: 'https://example.invalid/o/r/pull/3' };
const notPushed: PushVerdict = { type: 'missing', lacks: [{ kind: 'not_pushed' }] };
const unverifiable: PushVerdict = { type: 'unverifiable', code: 'origin_unreadable' };

let db: SqliteDatabase;
let runtime: FakeStepRuntime;
let runner: StepRunner;

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  runtime = new FakeStepRuntime();
  // The real runtime writes that the row was told, and is not being checked, with the message it sends.
  runtime.onTell = async (id) => { db.prepare('UPDATE run_steps SET push_check = NULL, push_told = 1 WHERE id = ?').run(id); };
  runner = new StepRunner(db, runtime, () => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

const pushStep = (more: Parameters<typeof step>[2] = {}) => step('push', [], { verify: 'push', ...more });

async function begin(steps = [pushStep()]): Promise<{ run: RunRef; rowId: number }> {
  const taskId = new SqliteThreadRepository(db).create({ title: 't', projectId: 1 }).id;
  const run = makeStepsRun(db, taskId, steps);
  await runner.begin(run);
  return { run, rowId: runtime.starts.at(-1)!.stepRowId };
}

const row = (id: number) => db.prepare('SELECT state, reason, push_check AS pushCheck, push_told AS pushTold FROM run_steps WHERE id = ?').get(id) as
  { state: string; reason: string | null; pushCheck: string | null; pushTold: number };
const runOf = (run: RunRef) => db.prepare('SELECT status, pr_url AS prUrl FROM runs WHERE id = ?').get(run.runId) as { status: string; prUrl: string | null };
const shown = (rowId: number) => ({ stepId: 'push', attempt: 1, rowIds: [rowId] });

/** A check that ends when the test says so. */
function held(verdict: PushVerdict): { open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  runtime.push = async () => {
    await wait;
    return verdict;
  };
  return { open };
}

/** A row whose confirmation a person is shown. */
async function waiting(verdict: PushVerdict = unverifiable): Promise<{ run: RunRef; rowId: number }> {
  runtime.push = async () => verdict;
  const made = await begin();
  await runner.onEnd(made.rowId, done);
  expect(row(made.rowId).state).toBe('confirm');
  return made;
}

describe('a step that pushes', () => {
  const left = { files: { left: { total: 1, names: ['new.py'] } }, untracked: ['new.py'] };
  const filesOf = (rowId: number) => JSON.parse((db.prepare('SELECT files FROM run_steps WHERE id = ?').get(rowId) as { files: string | null }).files ?? 'null');

  it('keeps the names it tells the conversation, also when the conversation is lost right after', async () => {
    runtime.push = async () => ({ type: 'missing', lacks: [{ kind: 'untracked', names: ['new.py'], total: 1 }], found: left });
    runtime.onTell = async () => { throw new Error('lost'); };
    const { rowId } = await begin();
    await runner.onEnd(rowId, done);
    expect(row(rowId).state).toBe('confirm');
    expect(filesOf(rowId)).toEqual(left.files);
  });

  it('forgets the files that are not there when it is looked at again', async () => {
    runtime.push = async () => ({ type: 'no_changes', found: left });
    const { run, rowId } = await begin();
    await runner.onEnd(rowId, done);
    expect(filesOf(rowId)).toEqual(left.files);
    runtime.push = async () => verified;
    await runner.decide(run, shown(rowId), { type: 'recheck' }, randomUUID());
    await vi.waitFor(() => expect(row(rowId).state).toBe('done'));
    expect(filesOf(rowId)).toBeNull();
  });

  it('keeps the names of what was left out and added, and says of the step where it began', async () => {
    const files = { left: { total: 1, names: ['a.pyc'] }, added: { total: 1, names: ['src.py'] } };
    runtime.push = async () => ({ type: 'verified', prUrl: null, found: { files, untracked: ['a.pyc'] } });
    runtime.onStart = async (start) => { db.prepare("UPDATE run_steps SET push_base = 'base-1' WHERE id = ?").run(start.stepRowId); };
    const { rowId } = await begin();
    await runner.onEnd(rowId, done);
    expect(runtime.pushAsked).toEqual([{ told: false, since: 'base-1' }]);
    const stored = db.prepare('SELECT files, untracked_files AS untracked FROM run_steps WHERE id = ?').get(rowId) as { files: string; untracked: string };
    expect([JSON.parse(stored.files), JSON.parse(stored.untracked)]).toEqual([files, ['a.pyc']]);
    const steps = new WaitingSteps(db, () => {});
    expect(steps.detail(steps.find(rowId)!).partners[0].files).toEqual(files);
  });

  it('asks a person, with the count, about new files that are all the step has', async () => {
    runtime.push = async () => ({ type: 'no_changes', found: { files: { left: { total: 2, names: ['a', 'b'] } }, untracked: ['a', 'b'] } });
    const { rowId } = await begin();
    await runner.onEnd(rowId, done);
    expect(row(rowId)).toMatchObject({ state: 'confirm', reason: 'push_only_new_files: 2' });
    // The hub's words, not to be shown as what an agent wrote.
    expect(new SqliteRunStepRepository(db).reasonParts(rowId)).toEqual([{ hub: 'push_only_new_files: 2', agent: null }]);
  });

  it('is done once the hub has found it so, and the run records the pull request', async () => {
    const check = held(verified);
    const { run, rowId } = await begin();
    const ended = runner.onEnd(rowId, done);
    await vi.waitFor(() => expect(row(rowId)).toMatchObject({ state: 'running', pushCheck: 'checking' }));
    expect(runOf(run).status).toBe('running');
    check.open();
    await ended;
    expect(row(rowId)).toMatchObject({ state: 'done', pushCheck: 'verified', reason: null });
    expect(runOf(run)).toEqual({ status: 'review', prUrl: 'https://example.invalid/o/r/pull/3' });
  });

  it('still waits for the approval the step asks for', async () => {
    const { rowId } = await begin([pushStep({ confirm: true })]);
    await runner.onEnd(rowId, done);
    expect(row(rowId)).toMatchObject({ state: 'confirm', pushCheck: 'verified' });
    expect(new WaitingSteps(db, () => {}).detail(new WaitingSteps(db, () => {}).find(rowId)!).canRecheck).toBe(false);
  });

  it('tells the conversation once what is missing, then asks a person', async () => {
    runtime.push = async () => notPushed;
    const { rowId } = await begin();
    await runner.onEnd(rowId, done);
    expect(runtime.told).toEqual([[rowId, [{ kind: 'not_pushed' }]]]);
    expect(row(rowId)).toMatchObject({ state: 'running', pushCheck: null, pushTold: 1 });
    await runner.onEnd(rowId, done);
    expect(runtime.told).toHaveLength(1);
    expect(row(rowId)).toMatchObject({ state: 'confirm', reason: 'push_not_pushed', pushCheck: null });
    const steps = new WaitingSteps(db, () => {});
    expect(steps.detail(steps.find(rowId)!).canRecheck).toBe(true);
  });

  it('says so when it was not checked for want of a registered repository', async () => {
    runtime.push = async () => ({ type: 'pr_not_checked' });
    const { rowId } = await begin();
    await runner.onEnd(rowId, done);
    expect(row(rowId)).toMatchObject({ state: 'done', pushCheck: 'pr_not_checked' });
  });

  it('asks a person when the missing part cannot be told to the conversation', async () => {
    runtime.push = async () => notPushed;
    runtime.onTell = async () => { throw new Error('in a terminal'); };
    const { rowId } = await begin();
    await runner.onEnd(rowId, done);
    expect(row(rowId)).toMatchObject({ state: 'confirm', reason: 'push_tell_failed: in a terminal', pushCheck: null });
  });

  it('holds up no other answer of the run while it is being checked', async () => {
    const check = held(verified);
    const taskId = new SqliteThreadRepository(db).create({ title: 't', projectId: 1 }).id;
    const run = makeStepsRun(db, taskId, [pushStep(), step('other', [], { confirm: true })]);
    await runner.begin(run);
    const idOf = (stepId: string) => runtime.starts.find((start) => start.stepId === stepId)!.stepRowId;
    const ended = runner.onEnd(idOf('push'), done);
    await vi.waitFor(() => expect(runtime.pushChecks).toHaveLength(1));
    await runner.onEnd(idOf('other'), done);
    await runner.decide(run, { stepId: 'other', attempt: 1, rowIds: [idOf('other')] }, { type: 'approve' }, randomUUID());
    expect(row(idOf('other')).state).toBe('done');
    expect(row(idOf('push')).pushCheck).toBe('checking');
    check.open();
    await ended;
    expect(runOf(run).status).toBe('review');
  });

  it('is not checked for a failure the agent reports', async () => {
    const { rowId } = await begin();
    await runner.onEnd(rowId, { outcome: 'failed', summary: null, reason: 'no access' });
    expect(runtime.pushChecks).toEqual([]);
  });
});

describe('what a person answers to a push that was not found done', () => {
  it('counts it as done and keeps that nobody checked it', async () => {
    const { run, rowId } = await waiting();
    await runner.confirm(run, shown(rowId), { type: 'approve' });
    expect(row(rowId)).toMatchObject({ state: 'done', pushCheck: 'accepted_unchecked', reason: 'push_unverifiable: origin_unreadable' });
  });

  it('has it done again as a new attempt, told anew', async () => {
    const { run, rowId } = await waiting();
    await runner.confirm(run, shown(rowId), { type: 'reject', comment: 'push it' });
    expect(row(rowId).state).toBe('cancelled');
    const next = runtime.starts.at(-1)!.stepRowId;
    expect(next).not.toBe(rowId);
    expect(row(next)).toMatchObject({ state: 'running', pushTold: 0 });
  });

  it('asks one new attempt for a button pressed twice', async () => {
    const { run, rowId } = await waiting();
    const answerId = randomUUID();
    const press = () => runner.decide(run, shown(rowId), { type: 'reject', comment: 'again' }, answerId);
    await press();
    await press();
    expect(runtime.starts).toHaveLength(2);
  });

  it('looks again without telling the agent, and once for a button pressed twice', async () => {
    const { run, rowId } = await waiting();
    runtime.pushChecks.length = 0;
    const check = held(notPushed);
    const answerId = randomUUID();
    const press = () => runner.decide(run, shown(rowId), { type: 'recheck' }, answerId);
    await press();
    await press();
    expect(row(rowId)).toMatchObject({ state: 'running', pushCheck: 'checking', reason: null });
    // Another button, pressed while it is looked at, has nothing to answer.
    await expect(runner.decide(run, shown(rowId), { type: 'recheck' }, randomUUID())).rejects.toMatchObject({ code: 'confirm_outdated' });
    check.open();
    await vi.waitFor(() => expect(row(rowId)).toMatchObject({ state: 'confirm', reason: 'push_not_pushed' }));
    expect(runtime.pushChecks).toHaveLength(1);
    expect(runtime.told).toEqual([]);
  });

  it('is done when looking again finds it so', async () => {
    const { run, rowId } = await waiting();
    runtime.push = async () => verified;
    await runner.confirm(run, shown(rowId), { type: 'recheck' });
    expect(row(rowId)).toMatchObject({ state: 'done', pushCheck: 'verified' });
    expect(runOf(run).status).toBe('review');
  });

  it('takes no recheck of a step that does not push', async () => {
    const { run, rowId } = await begin([step('push', [], { confirm: true })]);
    await runner.onEnd(rowId, done);
    await expect(runner.confirm(run, shown(rowId), { type: 'recheck' })).rejects.toMatchObject({ code: 'nothing_to_recheck' });
  });
});

describe('stopping and restarting while a push is checked', () => {
  /** As `onEnd` is left when the row is being checked and the check has not ended. */
  async function checking(): Promise<{ run: RunRef; rowId: number; open: () => void; ended: Promise<void> }> {
    const check = held(verified);
    const made = await begin();
    const ended = runner.onEnd(made.rowId, done);
    await vi.waitFor(() => expect(runtime.pushChecks).toHaveLength(1));
    return { ...made, open: check.open, ended };
  }

  function restart(): void {
    runner.close();
    runner = new StepRunner(db, runtime, () => undefined);
  }
  const recoverAll = () => recoverRuns(runner, new SqliteStepsRunStore(db).recoverable(), () => {});

  it('does not wait for the check to stop the run, and records nothing of it', async () => {
    const { run, rowId, open, ended } = await checking();
    await runner.stop(run);
    expect(row(rowId).state).toBe('cancelled');
    open();
    await ended;
    expect(row(rowId).state).toBe('cancelled');
    expect(runOf(run)).toEqual({ status: 'failed', prUrl: null });
  });

  it('checks again after a restart, without asking the agent again', async () => {
    const { run, rowId, open, ended } = await checking();
    restart();
    open();
    await ended;
    expect(row(rowId)).toMatchObject({ state: 'running', pushCheck: 'checking' });
    runtime.push = async () => verified;
    await Promise.all([recoverAll(), recoverAll()]);
    await vi.waitFor(() => expect(row(rowId)).toMatchObject({ state: 'done', pushCheck: 'verified' }));
    expect(runtime.pushChecks).toHaveLength(2);
    expect(runtime.resumes).toEqual([]);
    expect(runtime.starts).toHaveLength(1);
    expect(runOf(run).status).toBe('review');
  });

  it('keeps a recheck across a restart, and stops it like any other', async () => {
    const { run, rowId } = await waiting();
    runtime.pushChecks.length = 0;
    const check = held(verified);
    await runner.decide(run, shown(rowId), { type: 'recheck' }, randomUUID());
    await vi.waitFor(() => expect(runtime.pushChecks).toHaveLength(1));
    restart();
    await recoverAll();
    await vi.waitFor(() => expect(runtime.pushChecks).toHaveLength(2));
    await runner.stop(run);
    check.open();
    await new Promise((resolve) => setImmediate(resolve));
    expect(row(rowId).state).toBe('cancelled');
    expect(runOf(run).prUrl).toBeNull();
  });

  it('stops and restarts a run that was sent back', async () => {
    const { run, rowId } = await waiting();
    await runner.decide(run, shown(rowId), { type: 'reject', comment: 'again' }, randomUUID());
    const next = runtime.starts.at(-1)!.stepRowId;
    const check = held(verified);
    const ended = runner.onEnd(next, done);
    await vi.waitFor(() => expect(row(next).pushCheck).toBe('checking'));
    await runner.stop(run);
    check.open();
    await ended;
    restart();
    await recoverAll();
    expect(row(next).state).toBe('cancelled');
  });
});
