// The confirmations and questions of a workflow run, held and given through the list.
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contract } from '@azito/contract';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import type { RunRef } from '../../runs/Run';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { SessionRequests } from '../../sessions/requests/SessionRequests';
import { SqliteRequestRepository } from '../../sessions/requests/SqliteRequestRepository';
import { SqliteSessionRepository } from '../../sessions/SqliteSessionRepository';
import { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { SqliteWaitingNamesRepository } from '../../waiting-items/SqliteWaitingNamesRepository';
import { WaitingItems } from '../../waiting-items/WaitingItems';
import type { SnapshotStep } from '../../workflows/snapshot/RunSnapshotContent';
import { StepRunner } from '../../workflows/steps/StepRunner';
import type { StepEnd } from '../../workflows/steps/StepRuntime';
import { FakeStepRuntime } from '../../workflows/steps/testing/fakeStepRuntime';
import { evaluate, step } from '../../workflows/steps/testing/snapshotSteps';
import { makeStepsRun, SECRET_ARG } from '../../workflows/steps/testing/stepRunFixture';
import { WaitingSteps } from '../../workflows/steps/waitingSteps';
import type { SourceItem } from '../AnswerSource';
import { HeldAnswerService } from '../HeldAnswerService';
import { SqliteHeldAnswerRepository } from '../SqliteHeldAnswerRepository';
import { FakeClock } from '../testing/fakeClock';
import { runStepSource, type RunStepAnswer } from './runStepSource';
import { sessionRequestSource } from './sessionRequestSource';

const done = { outcome: 'done' as const, summary: 'all fine, approved', reason: null, choice: null };
const failed = { outcome: 'failed' as const, summary: null, reason: 'broke' };
const question = (questionId: string, text = 'Which?\nMore') => ({ outcome: 'question' as const, questionId, question: text });
const approve: RunStepAnswer = { action: 'approve' };
const reject: RunStepAnswer = { action: 'reject', comment: 'once more' };
const say: RunStepAnswer = { action: 'answer', text: 'blue' };

let db: SqliteDatabase;
let runtime: FakeStepRuntime;
let runner: StepRunner;
let clock: FakeClock;
let source: ReturnType<typeof runStepSource>;
let service: HeldAnswerService;
let changes: number;

function serviceOn(stepRunner: StepRunner): HeldAnswerService {
  source = runStepSource({ waiting: new WaitingSteps(db, () => {}), runner: stepRunner });
  return new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(db), sources: { action: source, session_request: source, wiki_proposal: source, run_decision: source, run_step: source, run_item: source, automation_fire: source, execution_approval: source },
    blocked: () => null, clock, delayMs: 5000, changed: () => {}, warn: () => {},
  });
}

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  runtime = new FakeStepRuntime();
  changes = 0;
  runner = new StepRunner(db, runtime, () => { changes += 1; });
  clock = new FakeClock();
  service = serviceOn(runner);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  service.stop();
  db.close();
  vi.restoreAllMocks();
});

async function begin(steps: SnapshotStep[]): Promise<RunRef> {
  const taskId = new SqliteThreadRepository(db).create({ title: 't', projectId: 1 }).id;
  const run = makeStepsRun(db, taskId, steps);
  await runner.begin(run);
  return run;
}

/** The row of the newest request of a step's partner. */
const rowId = (stepId: string, lane = 0): number =>
  runtime.starts.filter((s) => s.stepId === stepId && s.lane === lane).at(-1)!.stepRowId;
const rows = () => db.prepare("SELECT step_id || '#' || attempt || '.' || lane || ':' || state AS at FROM run_steps ORDER BY id")
  .pluck().all() as string[];
const listed = (): SourceItem[] => source.list();
const only = (): SourceItem => {
  expect(listed()).toHaveLength(1);
  return listed()[0];
};
const held = (item: SourceItem, answer: RunStepAnswer, id = randomUUID() as string) => {
  service.hold({ id, source: 'run_step', itemId: item.itemId, rev: item.rev, answer, openedDetail: true }, OPERATOR_PRINCIPAL);
  return id;
};
const stateOf = (id: string) => db.prepare('SELECT state, reason_code AS code FROM held_answers WHERE id = ?').get(id);
const send = (): Promise<void> => clock.advance(5000);
const gate = (): Promise<void> => new Promise(() => {});

describe('a confirmation in the list', () => {
  it('is one item for the partners of a step, once all of them have ended, with what each returned', async () => {
    await begin([step('a', [], { confirm: true, profiles: ['p1', 'p2'], label: 'Review' }), step('b', ['a'])]);
    await runner.onEnd(rowId('a', 0), done);
    expect(listed()).toEqual([]);
    await runner.onEnd(rowId('a', 1), failed);
    const item = only();
    expect(item).toMatchObject({
      itemId: String(rowId('a', 1)), title: 'Review', titleKey: 'step', openFirst: true, irreversible: false, choices: [], commentable: null, kind: 'confirm',
    });
    const detail = await source.detail(item.itemId);
    expect(detail).toMatchObject({
      reasons: ['max_retries: broke'], workflow: 'The workflow', stepLabel: 'Review', attempt: 1, question: null, choices: null,
      partners: [{ name: 'a 1/2 [p1]', summary: 'all fine, approved' }, { name: 'a 2/2 [p2]', reason: 'max_retries: broke' }],
    });
    expect(Object.keys(detail!)[0]).toBe('reasons');
    expect(JSON.stringify(detail)).not.toContain(SECRET_ARG);
  });

  it('is sent once written, without waiting for the next step to be taken up, and moves the run once', async () => {
    await begin([step('a', [], { confirm: true }), step('b', ['a'])]);
    await runner.onEnd(rowId('a'), done);
    const item = only();
    runtime.onStart = gate;
    const id = held(item, approve);
    await send();
    expect(stateOf(id)).toMatchObject({ state: 'sent' });
    await source.answer(item.itemId, { rev: item.rev, answer: approve, answerId: id, actor: OPERATOR_PRINCIPAL });
    expect(runtime.asked()).toEqual(['a#1.0', 'b#1.0']);
    expect(listed()).toEqual([]);
    await expect(source.answer(item.itemId, { rev: item.rev, answer: approve, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL }))
      .rejects.toMatchObject({ code: 'already_answered' });
  });

  it('comes back as `changed` when a late result arrived while it was held', async () => {
    runtime.failStart = () => new Error('no place');
    await begin([step('a')]);
    const id = held(only(), approve);
    await runner.onEnd(rowId('a'), done);
    await send();
    expect(stateOf(id)).toEqual({ state: 'returned', code: 'changed' });
    expect(rows()).toEqual(['a#1.0:confirm']);
  });

  it.each(['confirmation', 'question'])('is not taken as shown when a step before it returned something after that: a %s', async (kind) => {
    // `a` could not be handed over; a person let the run go on, and what it returned arrives later.
    runtime.failStart = (start) => (start.stepId === 'a' ? new Error('no place') : null);
    await begin([step('a'), step('b', ['a'], { confirm: true })]);
    const earlier = runtime.starts[0].stepRowId;
    const first = randomUUID();
    service.hold({ id: first, source: 'run_step', itemId: only().itemId, rev: only().rev, answer: approve, openedDetail: true }, OPERATOR_PRINCIPAL);
    await send();
    await runner.onEnd(rowId('b'), kind === 'question' ? question('q1') : done);
    const item = only();
    const id = held(item, kind === 'question' ? say : approve);
    await runner.onEnd(earlier, { ...done, summary: 'something else' });
    expect(only().rev).not.toBe(item.rev);
    await send();
    expect(stateOf(id)).toEqual({ state: 'returned', code: 'changed' });
    expect(runtime.answers).toEqual([]);
  });

  it('does not take an answer to a question whose earlier step returns something while the answer waits for the run', async () => {
    runtime.failStart = (start) => (start.stepId === 'a' ? new Error('no place') : null);
    await begin([step('a'), step('b', ['a'], { confirm: true })]);
    const earlier = runtime.starts[0].stepRowId;
    await source.answer(only().itemId, { rev: only().rev, answer: approve, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL });
    await runner.onEnd(rowId('b'), question('q1'));
    const item = only();

    // Both at once: the answer is read before the result is written, and written after it.
    const late = runner.onEnd(earlier, { ...done, summary: 'something else' });
    const given = source.answer(item.itemId, { rev: item.rev, answer: say, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL });

    await expect(given).rejects.toMatchObject({ code: 'changed' });
    await late;
    expect(runtime.answers).toEqual([]);
    expect(only()).toMatchObject({ itemId: item.itemId });
    await source.answer(item.itemId, { rev: only().rev, answer: say, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL });
    expect(runtime.answers).toHaveLength(1);
  });

  it.each<[string, (run: RunRef) => Promise<void> | void]>([
    ['the run was stopped', (run) => runner.stop(run)],
    ['a new run has begun', (run) => {
      db.prepare("INSERT INTO runs (task_id, number, status, started_at) VALUES (?, 2, 'review', datetime('now'))").run(run.taskId);
    }],
  ])('comes back as `already_answered` when %s while it was held', async (_name, act) => {
    const run = await begin([step('a', [], { confirm: true })]);
    await runner.onEnd(rowId('a'), done);
    const id = held(only(), approve);
    await act(run);
    await send();
    expect(stateOf(id)).toEqual({ state: 'returned', code: 'already_answered' });
    expect(listed()).toEqual([]);
  });

  it('leaves nothing behind when the write fails, and can be given again', async () => {
    await begin([step('a', [], { confirm: true }), step('b', ['a'])]);
    await runner.onEnd(rowId('a'), done);
    const item = only();
    db.exec("CREATE TRIGGER broken BEFORE INSERT ON run_steps BEGIN SELECT RAISE(ABORT, 'disk'); END");
    const id = held(item, approve);
    await send();
    expect(stateOf(id)).toEqual({ state: 'returned', code: 'failed' });
    expect(rows()).toEqual(['a#1.0:confirm']);
    expect(only().rev).toBe(item.rev);
    db.exec('DROP TRIGGER broken');
    const again = held(only(), approve);
    await send();
    expect(stateOf(again)).toMatchObject({ state: 'sent' });
  });

  it('counts as sent when the hub went away right after the write, and the recovery asks the next step once', async () => {
    const run = await begin([step('a', [], { confirm: true }), step('b', ['a'])]);
    await runner.onEnd(rowId('a'), done);
    const item = only();
    // The next step never gets to its conversation.
    runtime.onStart = gate;
    const id = held(item, approve);
    await send();
    runner.close();
    const after = new FakeStepRuntime();
    const next = new StepRunner(db, after, () => {});
    const again = serviceOn(next);
    await source.answer(item.itemId, { rev: item.rev, answer: approve, answerId: id, actor: OPERATOR_PRINCIPAL });
    await next.recover(run);
    await vi.waitFor(() => expect(after.asked()).toEqual(['b#1.0']));
    expect(rows()).toEqual(['a#1.0:done', 'b#1.0:running']);
    again.stop();
  });

  it('stays to be sent when the hub is stopping, as nothing was written', async () => {
    await begin([step('a', [], { confirm: true })]);
    await runner.onEnd(rowId('a'), done);
    const id = held(only(), approve);
    // As the hub goes down with the answer on its way: it stops the held answers, then the steps.
    const decide = runner.decide.bind(runner);
    vi.spyOn(runner, 'decide').mockImplementation((...args) => {
      service.stop();
      runner.close();
      return decide(...args);
    });
    await send();
    expect(stateOf(id)).toMatchObject({ state: 'sending' });
    expect(rows()).toEqual(['a#1.0:confirm']);
  });

  it('is sent when the next step could not be started, which then shows as a new confirmation', async () => {
    await begin([step('a', [], { confirm: true }), step('b', ['a'])]);
    await runner.onEnd(rowId('a'), done);
    runtime.failStart = () => new Error('no worktree');
    const id = held(only(), approve);
    await send();
    expect(stateOf(id)).toMatchObject({ state: 'sent' });
    await vi.waitFor(() => expect(rows()).toEqual(['a#1.0:done', 'b#1.0:confirm']));
    expect(await source.detail(only().itemId)).toMatchObject({ reasons: ['start_failed: no worktree'] });
  });

  it('is a new item when the step that was sent back waits again', async () => {
    await begin([step('a', [], { confirm: true })]);
    await runner.onEnd(rowId('a'), done);
    const first = only();
    held(first, reject);
    await send();
    await runner.onEnd(rowId('a'), done);
    expect(only().itemId).not.toBe(first.itemId);
    expect(runtime.starts.at(-1)).toMatchObject({ attempt: 2, comment: 'once more' });
  });

  const parts = async () => (await source.detail(only().itemId) as { reasonParts: unknown }).reasonParts;
  const hub = (said: string) => ({ hub: said, agent: null });

  it.each<[string, StepEnd, unknown[]]>([
    // Words of the hub's that an agent writes stay the agent's.
    ['a failure that reads as the hub’s word', { outcome: 'failed', summary: null, reason: 'stopped_by_user' }, [{ hub: 'max_retries', agent: 'stopped_by_user' }]],
    ['a failure that reads as the hub’s sentence', { outcome: 'failed', summary: null, reason: 'pr_base_missing: main (checked, approve)' },
      [{ hub: 'max_retries', agent: 'pr_base_missing: main (checked, approve)' }]],
    ['a reply with no report', { outcome: 'no_report', reason: null, agentText: 'push_no_changes' }, [{ hub: 'no_report', agent: 'push_no_changes' }]],
    ['a turn that ended with nothing', { outcome: 'no_report', reason: null }, [hub('no_report')]],
    ['a turn that broke with what it said', { outcome: 'error', reason: 'failed', agentText: 'stderr' }, [{ hub: 'error: failed', agent: 'stderr' }]],
    ['what could not be stopped after a report', { outcome: 'error', reason: 'leftovers_not_stopped: x; failed', agentText: 'broke' },
      [{ hub: 'error: leftovers_not_stopped: x; failed', agent: 'broke' }]],
  ])('keeps the hub’s words and an agent’s apart: %s', async (_what, end, expected) => {
    await begin([step('a', [])]);
    await runner.onEnd(rowId('a'), end);
    await vi.waitFor(() => expect(only()).toBeDefined());
    expect(await parts()).toEqual([expected]);
  });

  it('adds what comes late after the hub’s words, still apart', async () => {
    await begin([step('a', [], { confirm: true }), step('b', ['a'])]);
    await runner.onEnd(rowId('a'), done);
    runtime.failStart = () => new Error('no worktree');
    held(only(), approve);
    await send();
    await vi.waitFor(() => expect(rows()).toEqual(['a#1.0:done', 'b#1.0:confirm']));
    expect(await parts()).toEqual([[hub('start_failed: no worktree')]]);

    await runner.onEnd(rowId('b'), failed);
    expect(await parts()).toEqual([[hub('start_failed: no worktree'), { hub: 'failed', agent: 'broke' }]]);
  });

  // A hub of an earlier version writes `reason` alone, over a row that had none or over the parts kept with it.
  it.each([['a row that had no reason', null], ['a row that had one', { outcome: 'no_report' as const, reason: null }]])(
    'says of a reason an earlier version wrote that its writer is not known: %s', async (_what, first) => {
      await begin([step('a', [], { confirm: true })]);
      await runner.onEnd(rowId('a'), first ?? done);
      expect(db.prepare('SELECT reason_parts AS kept FROM run_steps WHERE reason IS NULL').all()).toEqual(first ? [] : [{ kept: null }]);
      db.prepare("UPDATE run_steps SET reason = 'stopped_by_user' WHERE id = ?").run(rowId('a'));
      expect(await parts()).toEqual([[{ hub: null, agent: null, unknown: 'stopped_by_user' }]]);
    });

  it('takes the choice of an evaluation, and needs none where the row has one', async () => {
    await begin([evaluate('a', ['x', 'y'], [], { confirm: true })]);
    await runner.onEnd(rowId('a'), { ...done, choice: 'nope' });
    const item = only();
    expect(await source.detail(item.itemId)).toMatchObject({ choices: ['x', 'y'], reasons: ['invalid_choice'] });
    expect(() => source.check(item.itemId, approve)).toThrow(expect.objectContaining({ code: 'choice_required' }));
    expect(() => source.check(item.itemId, { action: 'approve', choice: 'z' })).toThrow(expect.objectContaining({ code: 'invalid_choice' }));
    expect(() => source.check(item.itemId, { action: 'approve', choice: 'x' })).not.toThrow();
    expect(() => source.check(item.itemId, say)).toThrow(expect.objectContaining({ code: 'answer_mismatch' }));

    await begin([evaluate('b', ['x', 'y'], [], { confirm: true })]);
    await runner.onEnd(rowId('b'), { ...done, choice: 'x' });
    expect(() => source.check(listed().at(-1)!.itemId, approve)).not.toThrow();
  });
});

describe('a question in the list', () => {
  it('is of the partner that asked, while the others go on, and only that one is told', async () => {
    await begin([step('a', [], { profiles: ['p1', 'p2'] })]);
    await runner.onEnd(rowId('a', 0), question('q1'));
    const item = only();
    expect(item).toMatchObject({ itemId: String(rowId('a', 0)), title: 'Which?', openFirst: false, choices: [], commentable: null });
    expect(item.titleKey).toBeUndefined();
    const id = held(item, say);
    await send();
    expect(stateOf(id)).toMatchObject({ state: 'sent' });
    await vi.waitFor(() => expect(runtime.answers).toEqual([[rowId('a', 0), 'q1', 'blue']]));
    await source.answer(item.itemId, { rev: item.rev, answer: say, answerId: id, actor: OPERATOR_PRINCIPAL });
    expect(runtime.answers).toHaveLength(1);
    expect(listed()).toEqual([]);
  });

  it('is a new one when the same text is asked again, and the old answer does not go to it', async () => {
    await begin([step('a')]);
    await runner.onEnd(rowId('a'), question('q1'));
    const first = only();
    const id = held(first, say);
    await send();
    await runner.onEnd(rowId('a'), question('q2'));
    expect(only().rev).not.toBe(first.rev);
    await source.answer(first.itemId, { rev: first.rev, answer: say, answerId: id, actor: OPERATOR_PRINCIPAL });
    expect(runtime.answers).toHaveLength(1);
    await expect(source.answer(first.itemId, { rev: first.rev, answer: say, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL }))
      .rejects.toMatchObject({ code: 'changed' });
  });

  it('leaves a permission request to its conversation: one item, and none after it is answered', async () => {
    const run = await begin([step('a')]);
    const sessionId = Number(db.prepare(
      "INSERT INTO sessions (number, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, for_step) VALUES (1, ?, 1, 'local', 'claude', 'h', '/w', 'default', 1)",
    ).run(run.taskId).lastInsertRowid);
    const requests = new SessionRequests(new SqliteRequestRepository(db), () => 'claude');
    requests.receive({ sessionId, turnId: null, generation: 1, runnerInstance: 1 }, {
      kind: 'request', requestId: 'r1', requestKind: 'permission', tool: 'Bash', input: { command: 'ls' }, suggestions: [],
    });
    await runner.onEnd(rowId('a'), question('request:1', 'answer it in the conversation'));
    const items = new WaitingItems({
      sources: {
        action: { ...source, list: () => [] },
        wiki_proposal: { ...source, list: () => [] },
        run_decision: { ...source, list: () => [] },
        session_request: sessionRequestSource({
          requests, sessions: new SqliteSessionRepository(db), warn: () => {}, service: { answer: async () => { throw new Error('not used'); } },
        }),
        run_step: source, run_item: source, automation_fire: source, execution_approval: source,
      },
      names: new SqliteWaitingNamesRepository(db), held: () => [], warn: () => {},
    });
    expect(items.list().items.map((item) => item.source)).toEqual(['session_request']);
    await runner.withdrawQuestion(rowId('a'), 'request:1');
    expect(listed()).toEqual([]);
    expect(new SqliteRunRepository(db).current(run.taskId).runId).toBe(run.runId);
  });
});

describe('a run that cannot be moved on, or is put away', () => {
  it('shows one item with the reason, and takes no answer', async () => {
    await begin([step('a', [], { confirm: true }), step('b')]);
    await runner.onEnd(rowId('a'), done);
    await runner.onEnd(rowId('b'), question('q1'));
    const confirmation = listed().find((item) => item.titleKey === 'step')!;
    const asked = listed().find((item) => item.titleKey === undefined)!;
    const ids = [held(confirmation, approve), held(asked, say)];
    // A newer snapshot that does not match its fingerprint.
    db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) SELECT run_id, kind, content, 'other' FROM run_snapshots").run();
    const item = only();
    expect(item).toMatchObject({ open: true, openFirst: true });
    expect(await source.detail(item.itemId)).toMatchObject({ reasons: ['snapshot_mismatch'], workflow: null });
    expect(() => source.check(item.itemId, approve)).toThrow(expect.objectContaining({ code: 'snapshot_mismatch' }));
    await send();
    expect(ids.map((id) => stateOf(id))).toEqual([
      { state: 'returned', code: 'snapshot_mismatch' }, { state: 'returned', code: 'snapshot_mismatch' },
    ]);
    expect(runtime.answers).toEqual([]);
  });

  it('refuses an answer for that reason also where the row that asked is not the one listed', async () => {
    await begin([step('a'), step('b')]);
    await runner.onEnd(rowId('a'), question('q1'));
    const asked = only();
    const id = held(asked, say);
    db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) SELECT run_id, kind, content, 'other' FROM run_snapshots").run();
    expect(only().itemId).not.toBe(asked.itemId);
    await send();
    expect(stateOf(id)).toEqual({ state: 'returned', code: 'snapshot_mismatch' });
  });

  it('warns once of a snapshot that cannot be read, however often the list is read', async () => {
    await begin([step('a', [], { confirm: true })]);
    await runner.onEnd(rowId('a'), done);
    db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) SELECT run_id, kind, 'broken', 'other' FROM run_snapshots").run();
    const warnings: string[] = [];
    const waiting = new WaitingSteps(db, (message) => warnings.push(message));
    waiting.list();
    waiting.list();
    expect(warnings).toHaveLength(1);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('leaves out only the run whose questions cannot be read, also when one item is read', async () => {
    const broken = await begin([step('a')]);
    await runner.onEnd(rowId('a'), question('q1'));
    const lost = only();
    await begin([step('b', [], { confirm: true })]);
    await runner.onEnd(rowId('b'), done);
    db.prepare('UPDATE runs SET pending_questions = ? WHERE id = ?').run('{broken', broken.runId);
    const kept = listed();
    expect(kept.map((item) => item.titleKey)).toEqual(['step']);
    expect(source.read(kept[0].itemId)).toMatchObject({ open: true });
    expect(source.read(lost.itemId)).toMatchObject({ open: false });
  });

  it('leaves the list with its thread archived, and is closed to an answer', async () => {
    const run = await begin([step('a', [], { confirm: true })]);
    await runner.onEnd(rowId('a'), done);
    const item = only();
    db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(run.taskId);
    expect(listed()).toEqual([]);
    expect(source.read(item.itemId)).toMatchObject({ open: false });
  });

  it('tells of every write, a stop and a late result among them', async () => {
    runtime.failStart = () => new Error('no place');
    const run = await begin([step('a')]);
    let seen = changes;
    await runner.onEnd(rowId('a'), done);
    expect(changes).toBeGreaterThan(seen);
    seen = changes;
    await runner.stop(run);
    expect(changes).toBeGreaterThan(seen);
  });

  it('refuses a blank comment and a blank answer', () => {
    const body = contract['POST /api/held-answers'].body;
    const input = { id: randomUUID(), source: 'run_step', itemId: '1', rev: 'r' };
    expect(body.safeParse({ ...input, answer: { action: 'reject', comment: '  ' } }).success).toBe(false);
    expect(body.safeParse({ ...input, answer: { action: 'answer', text: '' } }).success).toBe(false);
    expect(body.safeParse({ ...input, answer: { action: 'reject' } }).success).toBe(false);
    expect(body.safeParse({ ...input, answer: { action: 'approve' } }).success).toBe(true);
  });
});

describe('a push the hub has not found done', () => {
  const pushStep = [step('push', [], { verify: 'push' })];
  async function unchecked(): Promise<{ run: RunRef; item: SourceItem }> {
    runtime.push = async () => ({ type: 'unverifiable', code: 'origin_unreadable' });
    const run = await begin(pushStep);
    await runner.onEnd(rowId('push'), done);
    return { run, item: only() };
  }

  it('can be looked at again, and is a new thing to answer when it is found as before', async () => {
    const { item } = await unchecked();
    expect(await source.detail(item.itemId)).toMatchObject({ canRecheck: true, reasons: ['push_unverifiable: origin_unreadable'] });
    const id = held(item, { action: 'recheck' });
    await send();
    expect(stateOf(id)).toMatchObject({ state: 'sent' });
    await vi.waitFor(() => expect(rows()).toEqual(['push#1.0:confirm']));
    expect(runtime.pushChecks).toHaveLength(2);
    expect(only().rev).not.toBe(item.rev);
  });

  it('can stop the run from where it is asked', async () => {
    const { run, item } = await unchecked();
    const id = held(item, { action: 'stop' });
    await send();
    expect(stateOf(id)).toMatchObject({ state: 'sent' });
    expect(rows()).toEqual(['push#1.0:cancelled']);
    expect(new SqliteRunRepository(db).current(run.taskId)).toEqual(run);
    expect(listed()).toEqual([]);
  });

  it('is not what a confirmation of another step can be answered with', async () => {
    await begin([step('a', [], { confirm: true })]);
    await runner.onEnd(rowId('a'), done);
    const item = only();
    for (const action of ['recheck', 'stop'] as const) {
      expect(() => held(item, { action })).toThrow(expect.objectContaining({ code: 'answer_mismatch' }));
    }
  });
});
