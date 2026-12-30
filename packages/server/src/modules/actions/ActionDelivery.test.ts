// The answers of confirmations reaching their conversations, with real runner processes and a fake claude.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { SessionError } from '../sessions/Session';
import { SqliteTurnRepository } from '../sessions/SqliteTurnRepository';
import { FakeTerminal } from '../sessions/testing/fakeTerminal';
import {
  createFixture, deliveries, destroyFixture, fakeLog, newConversation, startHarness, until,
  type Fixture, type Harness, type HarnessOptions,
} from '../sessions/testing/sessionHarness';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import type { Action, ActionAnswer } from './Action';
import { ActionDelivery, type ActionDeliveryDeps } from './ActionDelivery';
import { ActionService } from './ActionService';
import { answerText } from './answerText';
import actionRoutes from './routes';
import { SqliteActionRepository } from './SqliteActionRepository';

// Real runner processes: slow on a loaded machine.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let terminal: FakeTerminal;
let hub: Harness;
let actions: ActionService;
let delivery: ActionDelivery;
let session: number;
let logged: string[];
let blocked: boolean;

const warn = (message: string) => { logged.push(message); };

/** The hub's parts over the fixture's database, wired as the app wires them. The delivery is not started. */
async function startHub(options: HarnessOptions = {}, override: Partial<ActionDeliveryDeps> = {}): Promise<void> {
  hub = await startHarness(fixture, {
    terminal: (db, gate) => terminal.build(db, gate), warn, answerContinued: (from, to) => actions.answerContinued(from, to), ...options,
  });
  actions = new ActionService(new SqliteActionRepository(hub.db), new SqliteThreadRepository(hub.db), () => { void delivery.kick(); });
  delivery = new ActionDelivery({
    actions,
    sessions: hub.sessions.service,
    isWaitingForUser: (id) => hub.sessions.requests.isWaitingForUser(id),
    isBlocked: () => blocked,
    warn,
    retryMs: 50,
    intervalMs: 100,
    ...override,
  });
  hub.sessions.events.subscribe((id) => delivery.conversationChanged(id));
}

function stopHub(): void {
  delivery.stop();
  hub.close();
}

async function restartHub(options: HarnessOptions = {}): Promise<void> {
  stopHub();
  await startHub(options);
}

beforeEach(async () => {
  fixture = createFixture();
  terminal = new FakeTerminal(fixture);
  logged = [];
  blocked = false;
  await startHub();
  session = await newConversation(hub.sessions, fixture);
});

afterEach(async () => {
  stopHub();
  terminal.destroy();
  await destroyFixture(fixture);
});

const threadOf = (id: number) => hub.db.prepare('SELECT task_id FROM sessions WHERE id = ?').pluck().get(id) as number;
const turns = (id = session) => hub.sessions.service.detail(id).turns;
const settled = (id = session) => until(() => turns(id).every((turn) => !['accepted', 'running'].includes(turn.state)), 'the turns');
const say = (text: string, id = session) => hub.sessions.service.send(id, { id: randomUUID(), text, kind: 'typed' });
async function talk(id = session): Promise<void> {
  await say('hello', id);
  await settled(id);
}

function ask(title = 'Which way', id = session): Action {
  return actions.create(threadOf(id), {
    requestId: randomUUID(), kind: 'confirm', title, irreversible: false, evidence: [{ type: 'reason', text: 'why' }],
    options: [{ id: 'a', label: 'Left' }, { id: 'b', label: 'Right' }],
  }, { sessionId: id, runId: null }).action;
}

/** Answers it and returns the ID its message is to have. */
function give(action: Action, answer: ActionAnswer = { action: 'choose', optionId: 'a' }): string {
  const answerId = randomUUID();
  actions.answer(action.id, { rev: action.rev, answer, answerId });
  return answerId;
}

const now = (action: Action) => actions.require(action.id);
const done = (action: Action) => until(() => now(action).state === 'done', `action ${action.id} to be done`);
const reasonIs = (action: Action, reason: string) => until(() => now(action).deliveryReason === reason, `the reason ${reason}`);
const delivered = { state: 'done', deliveredAt: expect.any(String), deliveryReason: null };
const waits = (reason: string) => ({ state: 'answered', deliveredAt: null, deliveryReason: reason });
const lost = (reason: string) => ({ state: 'done', deliveredAt: null, deliveryReason: reason });

describe('handing an answer to the conversation that asked', () => {
  it('sends it once, in the words of the hub, and takes a stopped conversation up again', async () => {
    await talk();
    await restartHub();
    const action = ask();
    const answerId = give(action, { action: 'choose', optionId: 'b', comment: 'go' });
    delivery.start();
    await done(action);
    await settled();
    expect(now(action)).toMatchObject(delivered);
    expect(deliveries(fixture, answerId)).toBe(1);
    expect(fakeLog(fixture).find((entry) => entry.user === answerId)?.text).toBe(answerText(now(action)));
    expect(turns().at(-1)).toMatchObject({ commandId: answerId, kind: 'answer', state: 'completed' });
  });

  it('is given to a conversation at work, which takes it in its turn', async () => {
    delivery.start();
    const release = path.join(fixture.root, 'release');
    await say(`hold:${release}`);
    const action = ask();
    const answerId = give(action);
    await done(action);
    expect(turns().at(-1)).toMatchObject({ commandId: answerId });
    expect(['accepted', 'running']).toContain(turns().at(-1)!.state);
    fs.writeFileSync(release, '');
    await settled();
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  it('waits while a permission request waits for the user', async () => {
    delivery.start();
    await say('permit:ls');
    await until(() => hub.sessions.requests.isWaitingForUser(session), 'the request');
    const action = ask();
    const answerId = give(action);
    await reasonIs(action, 'waiting_input');
    expect(now(action)).toMatchObject(waits('waiting_input'));
    expect(deliveries(fixture, answerId)).toBe(0);
    await hub.sessions.service.answer(session, hub.sessions.requests.list(session).at(-1)!.id, { action: 'allow', scope: 'once' }, null);
    await done(action);
    expect(now(action)).toMatchObject(delivered);
    await settled();
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  // The stand-in for a terminal is a shell script (see `vitest.windowsExclude.ts`).
  it.skipIf(process.platform === 'win32')('types nothing while the CLI has the conversation, and sends it when the chat has it again', async () => {
    await talk();
    delivery.start();
    await hub.sessions.handoff.toTerminal(session, false);
    await until(() => terminal.live().length > 0, 'the CLI');
    const action = ask();
    const answerId = give(action);
    await reasonIs(action, 'in_terminal');
    expect(now(action)).toMatchObject(waits('in_terminal'));
    expect(deliveries(fixture, answerId)).toBe(0);
    const back = { end: true, endSeen: null, conversation: 'chat' as const, seen: null };
    await hub.sessions.handoff.toChat(session, back).catch((err: { code: string; details: { running: string } }) => {
      if (err.code !== 'terminal_running') throw err;
      return hub.sessions.handoff.toChat(session, { ...back, endSeen: err.details.running });
    });
    await done(action);
    await settled();
    expect(now(action)).toMatchObject(delivered);
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  it('waits while the conversation is archived, and arrives when it is back', async () => {
    await talk();
    delivery.start();
    // Asked before: archiving the thread's only conversation archives the thread too.
    const action = ask();
    await hub.sessions.service.archive(session, true);
    const answerId = give(action);
    await reasonIs(action, 'archived');
    hub.db.prepare('UPDATE sessions SET archived_at = NULL WHERE id = ?').run(session);
    await done(action);
    expect(now(action)).toMatchObject(delivered);
    await settled();
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  it('waits while a cut-off message waits for the user, and arrives once they have chosen', async () => {
    await talk();
    const turnRepo = new SqliteTurnRepository(hub.db);
    const cutId = randomUUID();
    const { generation } = hub.sessions.service.detail(session).session;
    turnRepo.record({ id: cutId, sessionId: session, generation, kind: 'user', body: 'x', written: 'x', turnKind: 'typed' });
    turnRepo.markReceived(cutId);
    turnRepo.finish(cutId, 'broken', 'runner_lost');
    delivery.start();
    const action = ask();
    const answerId = give(action);
    await reasonIs(action, 'needs_resolution');
    expect(deliveries(fixture, answerId)).toBe(0);
    await hub.sessions.service.resolve(session, turns().at(-1)!.id, { action: 'end' });
    await done(action);
    expect(now(action)).toMatchObject(delivered);
    await settled();
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  it.each([
    ['an agent that does not answer', new AgentUnreachableError('gone', 'unreachable'), waits('server_unreachable')],
    ['a server that cannot be reached', new SessionError(409, 'server_unreachable', 'x'), waits('server_unreachable')],
    ['a CLI that took the conversation meanwhile', new SessionError(409, 'owned_by_terminal', 'x'), waits('in_terminal')],
    ['a conversation removed meanwhile', new SessionError(404, 'session_not_found', 'x'), lost('conversation_gone')],
    ['a harness this version does not have', new SessionError(409, 'harness_unsupported', 'x'), lost('harness_unsupported')],
    ['a conversation stopped for good', new SessionError(409, 'conversation_conflict', 'x'), lost('conversation_conflict')],
  ])('keeps what %s comes to', async (_name, refusal, expected) => {
    stopHub();
    await startHub({}, { sessions: { send: async () => { throw refusal; }, turnOfCommand: () => null, commandState: () => null } });
    const action = ask();
    give(action);
    delivery.start();
    await until(() => now(action).deliveryReason !== null, 'a reason');
    expect(now(action)).toMatchObject(expected);
  });

  it('is done with the reason when the conversation is gone', async () => {
    const action = ask();
    give(action);
    hub.db.prepare('DELETE FROM sessions WHERE id = ?').run(session);
    delivery.start();
    await done(action);
    expect(now(action)).toMatchObject(lost('conversation_gone'));
  });

  it('is delivered when the reply to it fails', async () => {
    delivery.start();
    const action = ask('fail');
    const answerId = give(action);
    await done(action);
    await settled();
    expect(turns().at(-1)).toMatchObject({ commandId: answerId, state: 'failed' });
    expect(now(action)).toMatchObject(delivered);
  });

  it('waits while nothing may be sent', async () => {
    blocked = true;
    delivery.start();
    const action = ask();
    const answerId = give(action);
    await delivery.kick();
    expect(now(action).state).toBe('answered');
    expect(deliveries(fixture, answerId)).toBe(0);
    blocked = false;
    await done(action);
    await settled();
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  it('gives five answers of one second in the order they were given', async () => {
    const asked = [1, 2, 3, 4, 5].map((n) => ask(`question ${n}`));
    const inOrder = [asked[3]!, asked[1]!, asked[4]!, asked[0]!, asked[2]!];
    const answerIds = inOrder.map((action) => give(action));
    hub.db.prepare("UPDATE actions SET answered_at = '2026-01-01 00:00:00' WHERE state = 'answered'").run();
    delivery.start();
    for (const action of inOrder) await done(action);
    await settled();
    const handed = fakeLog(fixture).flatMap((entry) => (answerIds.includes(entry.user as string) ? [entry.user] : []));
    expect(handed).toEqual(answerIds);
  });

  it('holds back no other conversation while one cannot take its answer', async () => {
    delivery.start();
    await say('permit:ls');
    await until(() => hub.sessions.requests.isWaitingForUser(session), 'the request');
    const other = await newConversation(hub.sessions, fixture);
    const stuck = ask();
    const free = ask('Which way', other);
    give(stuck);
    give(free);
    await done(free);
    expect(now(free)).toMatchObject(delivered);
    expect(now(stuck).state).toBe('answered');
  });

  it('neither names the chat nor counts as a message of the user', async () => {
    delivery.start();
    const action = ask('Name of the chat');
    give(action);
    await done(action);
    await settled();
    expect(hub.sessions.service.detail(session).session.title).toBeNull();
    await talk();
    expect(hub.sessions.service.detail(session).session.title).toBe('hello');
  });
});

describe('a hub that ends on the way', () => {
  beforeEach(() => talk());

  const messageOf = (action: Action, answerId: string) => ({ id: answerId, text: answerText(now(action)), kind: 'answer' as const });

  it('before sending: the next one sends it', async () => {
    const action = ask();
    const answerId = give(action);
    await restartHub();
    delivery.start();
    await done(action);
    await settled();
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  it('right after writing the message down: it is sent once, under the same ID', async () => {
    const action = ask();
    const answerId = give(action);
    const { id, text } = messageOf(action, answerId);
    const { generation } = hub.sessions.service.detail(session).session;
    new SqliteTurnRepository(hub.db).record({ id, sessionId: session, generation, kind: 'user', body: text, written: text, turnKind: 'answer' });
    await restartHub();
    delivery.start();
    await done(action);
    await settled();
    expect(now(action)).toMatchObject(delivered);
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  it.each([
    ['as this version words it', (text: string) => text],
    ['in other words, by another version', () => 'the answer in another form'],
  ])('after the message arrived, %s: done without sending', async (_name, worded) => {
    const action = ask();
    const answerId = give(action);
    const message = messageOf(action, answerId);
    await hub.sessions.service.send(session, { ...message, text: worded(message.text) });
    await settled();
    await restartHub();
    delivery.start();
    await done(action);
    expect(now(action)).toMatchObject(delivered);
    await settled();
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  it('does not send again what may or may not have arrived', async () => {
    await restartHub({ crashableRunner: true });
    // A conversation with no runner yet: the one started for the answer dies at the step named.
    const fresh = await newConversation(hub.sessions, fixture);
    const action = ask('Which way', fresh);
    fs.writeFileSync(path.join(fixture.root, 'crash-runner'), 'accepted');
    const answerId = give(action);
    delivery.start();
    await done(action);
    expect(now(action)).toMatchObject(lost('delivery_unknown'));
    expect(turns(fresh).at(-1)).toMatchObject({ commandId: answerId, state: 'broken', resolution: null });
    expect(deliveries(fixture, answerId)).toBe(0);
  });
});

describe('an answer read with the tool', () => {
  beforeEach(() => talk());

  it('counts as delivered and is not sent', async () => {
    const action = ask();
    const answerId = give(action);
    await delivery.handOver(action.id);
    delivery.start();
    await delivery.kick();
    expect(now(action)).toMatchObject(delivered);
    expect(deliveries(fixture, answerId)).toBe(0);
  });

  it('arrives once when it is read while being sent', async () => {
    delivery.start();
    const action = ask();
    blocked = true;
    const answerId = give(action);
    blocked = false;
    await Promise.all([delivery.kick(), delivery.handOver(action.id)]);
    await done(action);
    await settled();
    expect(deliveries(fixture, answerId)).toBe(1);
  });
});

describe('an answer written down as a message the conversation is still to get', () => {
  beforeEach(() => talk());

  function written(action: Action, answerId: string): SqliteTurnRepository {
    const turnRepo = new SqliteTurnRepository(hub.db);
    const { generation } = hub.sessions.service.detail(session).session;
    const text = answerText(now(action));
    turnRepo.record({ id: answerId, sessionId: session, generation, kind: 'user', body: text, written: text, turnKind: 'answer' });
    return turnRepo;
  }

  it('is not shown by the tool too, and arrives once', async () => {
    const action = ask();
    const answerId = give(action);
    written(action, answerId);
    expect(await delivery.handOver(action.id)).toBe('on_its_way');
    expect(now(action)).toMatchObject({ state: 'answered', deliveredAt: null });
    await restartHub();
    delivery.start();
    await done(action);
    await settled();
    expect(await delivery.handOver(action.id)).toBe('read');
    expect(deliveries(fixture, answerId)).toBe(1);
  });

  it('is shown by the tool once it is known that the message will not arrive', async () => {
    const action = ask();
    const answerId = give(action);
    written(action, answerId).finish(answerId, 'failed', 'archived');
    expect(await delivery.handOver(action.id)).toBe('read');
    expect(now(action)).toMatchObject(lost('archived'));
  });

  it.each([
    ['before the hub marked it delivered', false],
    ['after it was marked delivered', true],
  ])('cut off before its turn %s: says so, and goes on as an answer', async (_name, marked) => {
    const action = ask();
    const answerId = give(action);
    const turnRepo = written(action, answerId);
    turnRepo.markReceived(answerId);
    if (marked) {
      delivery.start();
      await done(action);
      expect(now(action)).toMatchObject(delivered);
    }
    turnRepo.finish(answerId, 'broken', 'claude_exited: SECRET output');
    delivery.start();
    await delivery.kick();
    await until(() => now(action).deliveryReason !== null, 'the reason');
    expect(now(action)).toMatchObject({ state: 'done', deliveredAt: expect.any(String), deliveryReason: 'claude_exited' });

    const continued = randomUUID();
    await hub.sessions.service.resolve(session, turns().at(-1)!.id, { action: 'continue', id: continued });
    await until(() => now(action).deliveryReason === null, 'the reason to go');
    await settled();
    expect(now(action)).toMatchObject(delivered);
    const handed = fakeLog(fixture).find((entry) => entry.user === continued)!.text as string;
    expect(handed.startsWith(`${answerText(now(action))}\n\nThe work on this message was cut off.`)).toBe(true);
    expect(turns().at(-1)).toMatchObject({ commandId: continued, kind: 'answer' });
  });
});

describe('a continued answer cut off again after its turn began', () => {
  it('has arrived, also when the hub only sees it after starting again', async () => {
    await talk();
    // The fake claude holds on to the continued message, which has the comment in it.
    const action = ask();
    const answerId = give(action, { action: 'comment', comment: `hold:${path.join(fixture.root, 'never')}` });
    const turnRepo = new SqliteTurnRepository(hub.db);
    const { generation } = hub.sessions.service.detail(session).session;
    const text = answerText(now(action));
    turnRepo.record({ id: answerId, sessionId: session, generation, kind: 'user', body: text, written: text, turnKind: 'answer' });
    turnRepo.markReceived(answerId);
    turnRepo.finish(answerId, 'broken', 'runner_lost');
    delivery.start();
    await done(action);
    await until(() => now(action).deliveryReason === 'runner_lost', 'the reason');
    delivery.stop();

    const continued = randomUUID();
    await hub.sessions.service.resolve(session, turns().at(-1)!.id, { action: 'continue', id: continued });
    await until(() => turns().at(-1)!.state === 'running', 'the turn to begin');
    new SqliteTurnRepository(hub.db).finish(continued, 'broken', 'claude_exited');
    await restartHub();
    delivery.start();
    await until(() => now(action).deliveryReason === null, 'the reason to go');
    expect(now(action)).toMatchObject(delivered);
  });
});

describe('what is kept and told of an answer', () => {
  const secrets = ['SECRET_TITLE', 'SECRET_COMMENT'];

  it('logs codes only, and keeps a fixed word as the reason', async () => {
    stopHub();
    await startHub({}, { sessions: {
      send: async () => { throw new Error('SECRET_COMMENT in a failure'); },
      turnOfCommand: () => null,
      commandState: () => null,
    } });
    const action = ask('SECRET_TITLE');
    give(action, { action: 'comment', comment: 'SECRET_COMMENT' });
    delivery.start();
    await reasonIs(action, 'error');
    expect(logged.length).toBeGreaterThan(0);
    for (const secret of secrets) expect(logged.join('\n')).not.toContain(secret);
  });

  it('puts nothing of it into what the user is told of the conversation', async () => {
    const told: object[] = [];
    await restartHub({ waiting: (event) => { told.push(event); } });
    delivery.start();
    // The comment makes the fake claude ask for a permission: the notice that names the conversation.
    const action = ask('SECRET_TITLE');
    give(action, { action: 'comment', comment: 'SECRET_COMMENT permit:ls' });
    await done(action);
    await until(() => told.length > 0, 'the notice');
    for (const secret of secrets) expect(JSON.stringify(told) + logged.join('\n')).not.toContain(secret);
  });

  it('tells through the API an answer cut off before it arrived from a delivered one', async () => {
    await talk();
    const arrived = ask();
    give(arrived);
    delivery.start();
    await done(arrived);
    await settled();
    delivery.stop();
    const cut = ask();
    const answerId = give(cut);
    const turnRepo = new SqliteTurnRepository(hub.db);
    const { generation } = hub.sessions.service.detail(session).session;
    turnRepo.record({ id: answerId, sessionId: session, generation, kind: 'user', body: 'x', written: 'x', turnKind: 'answer' });
    // As archiving ends a message that claude certainly never had.
    turnRepo.finish(answerId, 'failed', 'archived');
    delivery.start();
    await done(cut);

    const app = Fastify();
    app.addHook('onRequest', async (request) => { request.principal = { class: 'operator' }; });
    await app.register(actionRoutes, { actionService: actions });
    const response = await app.inject('/api/actions?state=closed');
    const listed = response.json() as Action[];
    await app.close();
    expect(listed.find((item) => item.id === arrived.id)).toMatchObject(delivered);
    expect(listed.find((item) => item.id === cut.id)).toMatchObject(lost('archived'));
  });
});
