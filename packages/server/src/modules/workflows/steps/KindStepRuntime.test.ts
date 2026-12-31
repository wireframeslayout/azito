import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../../shared/db/Database';
import { KindStepRuntime, type StepPartner } from './KindStepRuntime';
import { SqliteStepsRunStore } from './SqliteStepsRunStore';
import { StepRunner } from './StepRunner';
import { FakeStepRuntime } from './testing/fakeStepRuntime';
import { evaluate, step } from './testing/snapshotSteps';
import { makeStepsRun } from './testing/stepRunFixture';
import { unavailableStepPartner } from './unavailableStepPartner';

let db: InstanceType<typeof Database>;
let agent: FakeStepRuntime;
let judge: FakeStepRuntime;
let runtime: KindStepRuntime;
let runner: StepRunner;

const over = (partners: Record<'agent' | 'evaluate', StepPartner>): void => {
  runtime = new KindStepRuntime({ db, partners: { ...partners, threads: unavailableStepPartner }, worktree: agent });
  runner = new StepRunner(db, runtime, () => undefined);
};

function makeRun(steps: Parameters<typeof makeStepsRun>[2], batch?: Parameters<typeof makeStepsRun>[3]) {
  const task = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run().lastInsertRowid);
  return makeStepsRun(db, task, steps, batch);
}

const rowIds = () => (db.prepare('SELECT id FROM run_steps ORDER BY id').all() as Array<{ id: number }>).map((row) => row.id);
const states = () => (db.prepare('SELECT state FROM run_steps ORDER BY id').all() as Array<{ state: string }>).map((row) => row.state);
const done = { outcome: 'done' as const, summary: 'ok', reason: null, choice: null };

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  agent = new FakeStepRuntime();
  judge = new FakeStepRuntime();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('KindStepRuntime', () => {
  it('gives both kinds to the one partner their rows name', async () => {
    over({ agent, evaluate: agent });
    await runner.begin(makeRun([step('a'), evaluate('q', ['yes', 'no'], ['a'])]));
    await runner.onEnd(rowIds()[0], done);
    expect(agent.asked()).toEqual(['a#1.0', 'q#1.0']);
    await runtime.cancel(rowIds()[1]);
    expect(agent.cancels).toEqual([rowIds()[1]]);
  });

  it('chooses the partner by the kind of the row\'s step', async () => {
    over({ agent, evaluate: judge });
    await runner.begin(makeRun([step('a'), evaluate('q', ['yes', 'no'], ['a'])]));
    const [first] = rowIds();
    await runner.onEnd(first, done);
    const [, second] = rowIds();
    await runtime.release(first);
    await runtime.releaseAfterStep(second);
    await runtime.answer(second, 'q1', 'yes');
    await runtime.release(second);
    await runtime.releaseAfterStep(second);
    await runtime.resume(second, { told: null, requestId: null, answer: null });
    await runtime.cancel(second);
    judge.facts.set(second, { busy: true });
    expect(runtime.isBusy(second)).toBe(true);
    expect([agent.asked(), judge.asked()]).toEqual([['a#1.0'], ['q#1.0']]);
    expect([agent.released, judge.releasedAfterStep]).toEqual([[first], [second, second]]);
    expect([judge.answers, judge.cancels, judge.resumes.map(([id]) => id)]).toEqual([[[second, 'q1', 'yes']], [second], [second]]);
    expect([agent.answers, agent.cancels, agent.resumes]).toEqual([[], [], []]);
  });

  it('stops the rows of a run whose snapshot cannot be read as a conversation\'s', async () => {
    over({ agent, evaluate: judge });
    const run = makeRun([evaluate('q', ['yes', 'no'])]);
    await runner.begin(run);
    const [row] = rowIds();
    // Snapshots are never rewritten: a newer one that cannot be read takes the place of the one the run was made with.
    db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', '{}', 'x')").run(run.runId);
    // As after a restart of the hub: what was read of a run before is not held any more.
    over({ agent, evaluate: judge });

    expect(await runner.stop(run)).toEqual([]);
    expect(agent.cancels).toEqual([row]);
    expect(judge.cancels).toEqual([]);
    expect(states()).toEqual(['cancelled']);
  });

  it('reads and checks a run\'s snapshot once, however many of its rows are asked about', async () => {
    over({ agent, evaluate: judge });
    const run = makeRun([step('a'), evaluate('q', ['yes', 'no'], ['a'])]);
    await runner.begin(run);
    await runner.onEnd(rowIds()[0], done);
    over({ agent, evaluate: judge });
    const read = vi.spyOn(SqliteStepsRunStore.prototype, 'snapshot');
    for (const row of rowIds()) { runtime.isBusy(row); runtime.isBusy(row); }
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('keeps nothing of a snapshot that cannot be read', async () => {
    over({ agent, evaluate: judge });
    const run = makeRun([evaluate('q', ['yes', 'no'])]);
    await runner.begin(run);
    const [row] = rowIds();
    over({ agent, evaluate: judge });
    const read = vi.spyOn(SqliteStepsRunStore.prototype, 'snapshot').mockReturnValueOnce(null);
    await runtime.cancel(row);
    await runtime.cancel(row);
    expect([agent.cancels, judge.cancels]).toEqual([[row], [row]]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('starts no conversation for a threads step: its row waits for a person with the reason', async () => {
    over({ agent, evaluate: judge });
    const copy = { workflow: { name: 'flow', layer: 'builtin' as const, version: 'v', label: 'Flow' }, steps: [step('p')] };
    const run = makeRun(
      [{ id: 'items', kind: 'threads', label: 'items', after: [], confirm: false, writes: true, workflow: 'flow', profiles: [] }],
      {
        maxParallel: 1, skipPr: true, child: copy, fix: copy,
        items: [{ threadId: 9, title: 't', request: 'r', after: [], inputTrust: 'trusted', selfReviewMaxAttempts: null }],
      },
    );
    await runner.begin(run);
    expect([agent.asked(), judge.asked()]).toEqual([[], []]);
    expect(db.prepare('SELECT state, reason FROM run_steps').all()).toEqual([{ state: 'confirm', reason: 'start_failed: batch_not_available' }]);
    expect(await runner.stop(run)).toEqual([]);
    expect([agent.cancels, judge.cancels]).toEqual([[], []]);
  });

  it('cleans up after a row that is gone as a conversation\'s', async () => {
    over({ agent, evaluate: judge });
    await runtime.cancel(999);
    await runtime.release(999);
    expect(agent.cancels).toEqual([999]);
  });
});
