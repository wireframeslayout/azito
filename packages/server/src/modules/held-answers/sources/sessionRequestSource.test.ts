// Held answers to the questions and permission requests of a real runner (with the fake claude).
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunnerUnreachableError } from '../../sessions/host/RunnerLink';
import type { Answer } from '../../sessions/requests/PendingRequest';
import type { SessionService } from '../../sessions/SessionService';
import { SqliteSessionRepository } from '../../sessions/SqliteSessionRepository';
import {
  createFixture, destroyFixture, fakeLog, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness,
} from '../../sessions/testing/sessionHarness';
import { HeldAnswerService } from '../HeldAnswerService';
import { SqliteHeldAnswerRepository } from '../SqliteHeldAnswerRepository';
import { FakeClock } from '../testing/fakeClock';
import { sessionRequestSource } from './sessionRequestSource';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const GOOD: Answer = { action: 'answer', answers: [{ selected: ['Blue'] }, { selected: ['A'] }] };

let fixture: Fixture;
let hub: Harness;
let session: number;
let clock: FakeClock;
let source: ReturnType<typeof sessionRequestSource>;
let service: HeldAnswerService;

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture);
  session = await newConversation(hub.sessions, fixture);
  clock = new FakeClock();
  source = sessionRequestSource({ requests: hub.sessions.requests, service: hub.sessions.service, sessions: new SqliteSessionRepository(hub.db), warn: () => {} });
  service = new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(hub.db), sources: { action: source, session_request: source, wiki_proposal: source, run_decision: source, execution_approval: source, run_step: source, run_item: source, automation_fire: source }, blocked: () => null,
    clock, delayMs: 5000, changed: () => {}, warn: () => {},
  });
});

afterEach(async () => {
  service.stop();
  hub.close();
  await destroyFixture(fixture);
});

const requests = () => hub.sessions.service.detail(session).requests;
const responses = () => fakeLog(fixture).filter((entry) => entry.response);

async function ask(text = 'ask'): Promise<{ itemId: string; rev: string }> {
  await hub.sessions.service.send(session, { id: randomUUID(), text, kind: 'typed' });
  await until(() => requests().at(-1)?.state === 'open', 'a request');
  const item = source.list().at(-1)!;
  return { itemId: item.itemId, rev: item.rev };
}

const hold = (item: { itemId: string; rev: string }, answer: unknown = GOOD, openedDetail?: boolean) => (
  service.hold({ id: randomUUID(), source: 'session_request', ...item, answer, openedDetail }, OPERATOR_PRINCIPAL).answer
);

async function sendNow(state: 'sent' | 'returned', id: string): Promise<void> {
  await clock.advance(5000);
  const read = () => (hub.db.prepare('SELECT state FROM held_answers WHERE id = ?').get(id) as { state: string }).state;
  await until(() => read() !== 'sending', 'the answer');
  expect(read()).toBe(state);
}

describe('a held answer to a question', () => {
  it('reaches claude once', async () => {
    const item = await ask();
    expect(source.read(item.itemId)).toMatchObject({ title: 'Color', irreversible: false, open: true, projectId: 1 });
    const held = hold(item);
    expect(requests().at(-1)!.state).toBe('open');
    await sendNow('sent', held.id);
    await until(() => requests().at(-1)!.state === 'delivered', 'delivery');
    expect(responses()).toHaveLength(1);
    // Given again with the same ID after the request is closed: it is in, and nothing is written.
    await expect(source.answer(item.itemId, { rev: item.rev, answer: GOOD, answerId: held.id, actor: OPERATOR_PRINCIPAL })).resolves.toBeUndefined();
    expect(responses()).toHaveLength(1);
  });

  it('is returned when the question was answered directly meanwhile', async () => {
    const item = await ask();
    const held = hold(item);
    await hub.sessions.service.answer(session, Number(item.itemId), { action: 'deny' }, null);
    await sendNow('returned', held.id);
    expect(service.list()).toMatchObject([{ reasonCode: 'already_answered' }]);
    await until(() => requests().at(-1)!.state === 'delivered', 'delivery');
    expect(responses()).toHaveLength(1);
  });

  it('is returned when the runner is gone', async () => {
    const item = await ask();
    const held = hold(item);
    process.kill(runnerRecord(fixture, session).pid, 'SIGKILL');
    await until(() => requests().at(-1)!.state === 'expired', 'expiry');
    await sendNow('returned', held.id);
    expect(service.list()).toMatchObject([{ reasonCode: 'request_expired' }]);
  });

  it('is not taken for a request that reads otherwise than it was read', async () => {
    const item = await ask();
    await expect(source.answer(item.itemId, { rev: 'earlier', answer: GOOD, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL })).rejects.toMatchObject({ code: 'changed' });
    expect(requests().at(-1)!.state).toBe('open');
  });

  it('is refused at once when it does not fit', async () => {
    const item = await ask();
    expect(() => hold(item, { action: 'answer', answers: [{ selected: ['Green'] }, { selected: ['A'] }] }))
      .toThrow(expect.objectContaining({ status: 400, code: 'invalid_answer' }));
  });
});

describe('a failure on the way to claude', () => {
  /** The source over a service whose `answer` is replaced. */
  const sourceOver = (answer: SessionService['answer']) => (
    sessionRequestSource({ requests: hub.sessions.requests, service: { answer }, sessions: new SqliteSessionRepository(hub.db), warn: () => {} })
  );

  it('counts as given when the answer was already written down', async () => {
    const item = await ask();
    const failingAfter = sourceOver(async (...args) => {
      await hub.sessions.service.answer(...args);
      throw new RunnerUnreachableError();
    });
    await expect(failingAfter.answer(item.itemId, { rev: item.rev, answer: GOOD, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL })).resolves.toBeUndefined();
  });

  it('is a refusal when nothing was written down', async () => {
    const item = await ask();
    const failingBefore = sourceOver(async () => { throw new RunnerUnreachableError(); });
    await expect(failingBefore.answer(item.itemId, { rev: item.rev, answer: GOOD, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL }))
      .rejects.toMatchObject({ code: 'unreachable' });
    expect(requests().at(-1)!.state).toBe('open');
  });
});

describe('a held answer to a permission request', () => {
  it('needs the detail opened, then allows the tool', async () => {
    const item = await ask('permit:deploy');
    expect(source.read(item.itemId)).toMatchObject({ title: 'Bash', irreversible: true });
    const allow: Answer = { action: 'allow', scope: 'once' };
    expect(() => hold(item, allow)).toThrow(expect.objectContaining({ code: 'open_detail_first' }));
    await sendNow('sent', hold(item, allow, true).id);
    await until(() => requests().at(-1)!.state === 'delivered', 'delivery');
    expect(responses()).toHaveLength(1);
  });
});

describe('the list', () => {
  it('leaves out what an archived conversation asked', async () => {
    await ask();
    hub.db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = ?").run(session);
    expect(source.list()).toEqual([]);
  });
});
