import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SessionError } from '../sessions/Session';
import type { SessionService } from '../sessions/SessionService';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { createFixture, deliveries, destroyFixture, newConversation, startHarness, until, type Fixture, type Harness } from '../sessions/testing/sessionHarness';
import { ChatNoticeCarrier } from './ChatNoticeCarrier';
import { noticeText, type ConversationMessage } from './ConversationMessage';
import { Conversations, type ConversationTarget } from './Conversations';
import { MessageDispatcher, type CarryOutcome, type NoticeCarrier } from './MessageDispatcher';
import { MessageService } from './MessageService';
import { SqliteMessageRepository } from './SqliteMessageRepository';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const delivered: CarryOutcome = { outcome: 'delivered' };
const later = (reason = 'busy'): CarryOutcome => ({ outcome: 'later', reason });
const failed = (reason = 'gone'): CarryOutcome => ({ outcome: 'failed', reason });

function message(overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  const id = overrides.id ?? randomUUID();
  return {
    id, threadId: id, replyTo: null, fromNumber: 1, toNumber: 2, fromName: 'W-1', body: 'the body', noticeId: randomUUID(),
    state: 'pending', reason: null, createdAt: '2026-01-01 00:00:00', notifiedAt: null, readAt: null, ...overrides,
  };
}

describe('MessageDispatcher', () => {
  let db: SqliteDatabase;
  let repo: SqliteMessageRepository;
  let conversations: Conversations;
  let sessionsRepo: SqliteSessionRepository;
  let clock: number;
  let warnings: string[];
  let messages: MessageService;

  beforeEach(() => {
    db = openDatabase(':memory:');
    db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p'), (2, 'q')").run();
    repo = new SqliteMessageRepository(db);
    conversations = new Conversations(db);
    sessionsRepo = new SqliteSessionRepository(db);
    clock = 10_000;
    warnings = [];
    messages = new MessageService({
      repo, conversations, nudge: () => {}, listSessions: () => [],
    });
  });

  function makeSession(projectId = 1): { id: number; number: number } {
    const session = sessionsRepo.create({
      projectId, serverName: 'local', taskId: null, harnessSessionId: randomUUID(), cwd: '/tmp', configDir: null,
      model: null, effort: null, permissionMode: 'bypassPermissions',
    });
    db.prepare('UPDATE sessions SET messaging_enabled = 1 WHERE id = ?').run(session.id);
    return { id: session.id, number: session.number };
  }

  function dispatcher(carrier: NoticeCarrier, extra: { isBlocked?: () => boolean } = {}): MessageDispatcher {
    return new MessageDispatcher({ repo, conversations, carrier, warn: (m) => warnings.push(m), now: () => clock, ...extra });
  }

  it('leaves a message given `later` pending, waits five seconds before trying the target again, and keeps what came in between', async () => {
    const a = makeSession();
    const b = makeSession(2);
    const calls: string[] = [];
    const outcomes: CarryOutcome[] = [later('busy'), delivered, delivered];
    const d = dispatcher({ carry: async (m) => { calls.push(m.id); return outcomes.shift() ?? delivered; } });
    const first = messages.send(a.id, { to: `W-${b.number}`, text: 'one' });
    await d.kick();
    expect(calls).toEqual([first.id]);
    expect(repo.findById(first.id)).toMatchObject({ state: 'pending', reason: 'busy', notifiedAt: null });
    const second = messages.send(a.id, { to: `W-${b.number}`, text: 'two' });
    clock += 4_999;
    await d.kick();
    expect(calls).toEqual([first.id]);
    clock += 1;
    await d.kick();
    expect(calls).toEqual([first.id, first.id, second.id]);
    expect(repo.findById(first.id)).toMatchObject({ state: 'notified', reason: null, notifiedAt: expect.any(String) });
    expect(repo.findById(second.id)).toMatchObject({ state: 'notified', reason: null });
  });

  it('stops that target after `later` without holding another target, and goes on after `failed`', async () => {
    const a = makeSession();
    const b = makeSession(2);
    const c = makeSession(1);
    const calls: string[] = [];
    const byId = new Map<string, CarryOutcome>();
    const d = dispatcher({ carry: async (m) => { calls.push(m.id); return byId.get(m.id) ?? delivered; } });
    const b1 = messages.send(a.id, { to: `W-${b.number}`, text: 'b1' });
    const b2 = messages.send(a.id, { to: `W-${b.number}`, text: 'b2' });
    const c1 = messages.send(a.id, { to: `W-${c.number}`, text: 'c1' });
    byId.set(b1.id, later('working'));
    byId.set(b2.id, failed('refused'));
    await d.kick();
    expect(calls).toEqual([b1.id, c1.id]);
    expect(repo.findById(b1.id)).toMatchObject({ state: 'pending', reason: 'working' });
    expect(repo.findById(c1.id)).toMatchObject({ state: 'notified' });
    byId.set(b1.id, delivered);
    clock += 5_000;
    await d.kick();
    expect(calls).toEqual([b1.id, c1.id, b1.id, b2.id]);
    expect(repo.findById(b1.id)).toMatchObject({ state: 'notified' });
    expect(repo.findById(b2.id)).toMatchObject({ state: 'failed', reason: 'refused' });
  });

  it('does nothing while blocked, and logs only ids and numbers when a carrier throws', async () => {
    const a = makeSession();
    const b = makeSession(2);
    db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run('SecretTargetName', b.id);
    db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run('SecretSenderName', a.id);
    let blocked = true;
    const sent = messages.send(a.id, { to: `W-${b.number}`, text: 'SecretBodyText' });
    const row = repo.findById(sent.id)!;
    const d = dispatcher({
      carry: async () => { throw Object.assign(new Error('contains SecretBodyText and SecretTargetName'), { code: 'E_NET' }); },
    }, { isBlocked: () => blocked });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'pending' });
    blocked = false;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'pending', reason: 'E_NET' });
    const log = warnings.join('\n');
    expect(log).toContain(row.id);
    expect(log).toContain(`W-${b.number}`);
    expect(log).toContain('E_NET');
    expect(log).not.toContain('SecretBodyText');
    expect(log).not.toContain('SecretSenderName');
    expect(log).not.toContain('SecretTargetName');
  });

  it('catches a ledger error with its code only and can run again on the next kick', async () => {
    const a = makeSession();
    const b = makeSession(2);
    const sent = messages.send(a.id, { to: `W-${b.number}`, text: 'SecretBodyText' });
    const spy = vi.spyOn(repo, 'pending').mockImplementationOnce(() => {
      throw Object.assign(new Error('SecretBodyText'), { code: 'E_DB' });
    });
    const d = dispatcher({ carry: async () => delivered });
    await expect(d.kick()).resolves.toBeUndefined();
    expect(warnings.join('\n')).toContain('E_DB');
    expect(warnings.join('\n')).not.toContain('SecretBodyText');
    expect(repo.findById(sent.id)).toMatchObject({ state: 'pending' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified' });
    spy.mockRestore();
  });

  it('looks only at a conversation that has a pending message of its own when it changes', async () => {
    const a = makeSession();
    const b = makeSession(2);
    const c = makeSession(1);
    const calls: string[] = [];
    const d = dispatcher({ carry: async (m) => { calls.push(m.id); return delivered; } });
    d.conversationChanged(b.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([]);
    const sent = messages.send(a.id, { to: `W-${c.number}`, text: 'to c' });
    d.conversationChanged(b.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([]);
    d.conversationChanged(c.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([sent.id]);
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified' });
  });

  it('a refusing conversation that reports changes while it refuses is not sent to again before the wait has passed', async () => {
    const a = makeSession();
    const b = makeSession(2);
    messages.send(a.id, { to: `W-${b.number}`, text: 'body' });
    let sendCalls = 0;
    let d: MessageDispatcher;
    const refusing = {
      send: async (sessionId: number) => {
        sendCalls += 1;
        for (let i = 0; i < 5; i += 1) d.conversationChanged(sessionId);
        throw new SessionError(409, 'earlier_pending', 'busy');
      },
      turnOfCommand: () => null,
    } as unknown as Pick<SessionService, 'send' | 'turnOfCommand'>;
    const carrier = new ChatNoticeCarrier({ conversations, sessions: () => refusing, warn: (m) => warnings.push(m) });
    d = new MessageDispatcher({ repo, conversations, carrier, warn: (m) => warnings.push(m), now: () => clock });
    await d.kick();
    expect(sendCalls).toBe(1);
    for (let i = 0; i < 20; i += 1) d.conversationChanged(b.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sendCalls).toBe(1);
    clock += 5_000;
    await d.kick();
    expect(sendCalls).toBe(2);
  });
});

describe('ChatNoticeCarrier', () => {
  function harness(targets: Record<number, ConversationTarget>, enabled: Set<string>, send: (sessionId: number, message: { id: string; text: string; kind: string }) => Promise<unknown>) {
    const conversations = {
      resolveNumber: (number: number) => targets[number] ?? null,
      isEnabled: (target: ConversationTarget) => enabled.has(`${target.kind}:${target.id}`),
    } as unknown as Conversations;
    const warnings: string[] = [];
    let sent: { sessionId: number; message: { id: string; text: string; kind: string } } | null = null;
    const turnOfCommand = (commandId: string) => { void commandId; return null; };
    const carrier = new ChatNoticeCarrier({
      conversations,
      sessions: () => ({
        send: async (sessionId: number, input: { id: string; text: string; kind: string }) => {
          sent = { sessionId, message: input };
          return send(sessionId, input);
        },
        turnOfCommand,
      }) as unknown as Pick<SessionService, 'send' | 'turnOfCommand'>,
      warn: (m) => warnings.push(m),
    });
    return { carrier, warnings, sent: () => sent };
  }

  const sessionTarget = (id: number, archivedAt: string | null = null): ConversationTarget =>
    ({ kind: 'session', id, number: id, title: null, archivedAt, projectId: 1 });
  const ok = async () => ({ turn: { state: 'completed' } });

  it('sends the fixed notice line with the notice id and kind, never the message body', async () => {
    const { carrier, sent } = harness({ 1: sessionTarget(1), 2: sessionTarget(2) }, new Set(['session:1', 'session:2']), ok);
    const m = message({ body: 'private body', fromNumber: 1, toNumber: 2 });
    expect(await carrier.carry(m)).toEqual(delivered);
    expect(sent()).toEqual({ sessionId: 2, message: { id: m.noticeId, text: noticeText(1, m.id), kind: 'notice' } });
    expect(sent()!.message.text).not.toContain(m.body);
  });

  it('answers terminal targets later; missing, archived or switched-off conversations failed', async () => {
    const targets: Record<number, ConversationTarget> = {
      1: sessionTarget(1), 2: sessionTarget(2), 3: sessionTarget(3, '2026-01-01 00:00:00'), 50: { kind: 'window', id: 50, number: 50 },
    };
    const enabled = new Set(['session:1', 'session:2', 'session:3', 'window:50']);
    const { carrier } = harness(targets, enabled, ok);
    expect(await carrier.carry(message({ toNumber: 50 }))).toEqual(later('terminal_not_supported'));
    expect(await carrier.carry(message({ toNumber: 999 }))).toEqual(failed('conversation_not_found'));
    expect(await carrier.carry(message({ toNumber: 3 }))).toEqual(failed('archived'));
    expect(await carrier.carry(message({ toNumber: 2, fromNumber: 999 }))).toEqual(delivered);
    enabled.delete('session:2');
    expect(await carrier.carry(message({ toNumber: 2 }))).toEqual(failed('messaging_off'));
    enabled.add('session:2');
    enabled.delete('session:1');
    expect(await carrier.carry(message({ toNumber: 2, fromNumber: 1 }))).toEqual(failed('messaging_off'));
  });

  it('maps a conversation error to later or failed, a failed turn to failed, and logs ids only', async () => {
    const targets = { 1: sessionTarget(1), 2: sessionTarget(2) };
    const enabled = new Set(['session:1', 'session:2']);
    for (const [error, outcome] of [
      [new SessionError(409, 'earlier_pending', 'busy'), later('earlier_pending')],
      [new SessionError(409, 'archived', 'gone'), failed('archived')],
      [new SessionError(404, 'session_not_found', 'gone'), failed('conversation_not_found')],
    ] as const) {
      const { carrier } = harness(targets, enabled, async () => { throw error; });
      expect(await carrier.carry(message())).toEqual(outcome);
    }
    const { carrier: failedTurn } = harness(targets, enabled, async () => ({ turn: { state: 'failed' } }));
    expect(await failedTurn.carry(message())).toEqual(failed('failed'));
    const m = message({ body: 'SecretBodyText', fromName: 'SecretName' });
    const { carrier: throws, warnings } = harness(targets, enabled, async () => {
      throw Object.assign(new Error('SecretBodyText SecretName'), { code: 'E_NET' });
    });
    expect(await throws.carry(m)).toEqual(later('E_NET'));
    expect(warnings.join('\n')).toContain(m.id);
    expect(warnings.join('\n')).not.toContain('SecretBodyText');
    expect(warnings.join('\n')).not.toContain('SecretName');
  });
});

describe('delivery through sessions (hub restarts)', () => {
  let fixture: Fixture;
  let hub: Harness | null;

  beforeEach(() => {
    fixture = createFixture();
    hub = null;
  });

  afterEach(async () => {
    hub?.close();
    await destroyFixture(fixture);
  });

  const start = () => startHarness(fixture);

  function numberOf(db: SqliteDatabase, sessionId: number): number {
    return (db.prepare('SELECT number FROM sessions WHERE id = ?').get(sessionId) as { number: number }).number;
  }

  function wire(h: Harness, repo: SqliteMessageRepository): MessageDispatcher {
    const conversations = new Conversations(h.db);
    const carrier = new ChatNoticeCarrier({ conversations, sessions: () => h.sessions.service, warn: () => {} });
    return new MessageDispatcher({ repo, conversations, carrier, warn: () => {} });
  }

  it('delivers a message written before the hub stopped once after it starts again, as a notice that does not name the chat', async () => {
    hub = await start();
    const a = await newConversation(hub.sessions, fixture);
    const b = await newConversation(hub.sessions, fixture);
    const aNumber = numberOf(hub.db, a);
    const bNumber = numberOf(hub.db, b);
    const repo = new SqliteMessageRepository(hub.db);
    const conversations = new Conversations(hub.db);
    const service = new MessageService({ repo, conversations, nudge: () => {}, listSessions: () => hub!.sessions.service.list({ archived: false }) });
    service.setEnabled(`W-${aNumber}`, true);
    service.setEnabled(`W-${bNumber}`, true);
    const sent = service.send(a, { id: randomUUID(), to: `W-${bNumber}`, text: 'delivered after restart' });
    const row = repo.findById(sent.id)!;
    hub.close();
    hub = await start();
    const repo2 = new SqliteMessageRepository(hub.db);
    const d = wire(hub, repo2);
    await d.kick();
    await until(() => deliveries(fixture, row.noticeId) === 1, 'the notice at the fake claude');
    expect(repo2.findById(sent.id)).toMatchObject({ state: 'notified', reason: null, notifiedAt: expect.any(String) });
    const detail = hub.sessions.service.detail(b);
    expect(detail.session.title).toBeNull();
    expect(detail.turns).toHaveLength(1);
    expect(detail.turns[0]).toMatchObject({ commandId: row.noticeId, kind: 'notice' });
    await d.kick();
    expect(deliveries(fixture, row.noticeId)).toBe(1);
  });

  it('hands a notice to claude once even when the hub stops after the handoff and before the ledger says notified', async () => {
    hub = await start();
    const a = await newConversation(hub.sessions, fixture);
    const b = await newConversation(hub.sessions, fixture);
    const aNumber = numberOf(hub.db, a);
    const bNumber = numberOf(hub.db, b);
    const repo = new SqliteMessageRepository(hub.db);
    const conversations = new Conversations(hub.db);
    const service = new MessageService({ repo, conversations, nudge: () => {}, listSessions: () => hub!.sessions.service.list({ archived: false }) });
    service.setEnabled(`W-${aNumber}`, true);
    service.setEnabled(`W-${bNumber}`, true);
    const id = randomUUID();
    const noticeId = randomUUID();
    repo.insert({
      id, threadId: id, replyTo: null, fromNumber: aNumber, toNumber: bNumber, fromName: `W-${aNumber}`,
      body: 'already handed over', noticeId, state: 'pending', reason: null,
    });
    await hub.sessions.service.send(b, { id: noticeId, text: noticeText(aNumber, id), kind: 'notice' });
    await until(() => deliveries(fixture, noticeId) === 1, 'the notice at the fake claude');
    await until(() => {
      const turn = hub!.sessions.service.detail(b).turns.find((t) => t.commandId === noticeId);
      return turn !== undefined && !['accepted', 'running'].includes(turn.state);
    }, 'the notice turn to end');
    hub.close();
    hub = await start();
    const repo2 = new SqliteMessageRepository(hub.db);
    const d = wire(hub, repo2);
    await d.kick();
    expect(repo2.findById(id)).toMatchObject({ state: 'notified', notifiedAt: expect.any(String) });
    expect(deliveries(fixture, noticeId)).toBe(1);
    expect(hub.sessions.service.detail(b).turns.filter((t) => t.commandId === noticeId)).toHaveLength(1);
  });

  it('takes a message for a conversation that is working while it works, and hands the notice over once', async () => {
    hub = await start();
    const a = await newConversation(hub.sessions, fixture);
    const b = await newConversation(hub.sessions, fixture);
    const aNumber = numberOf(hub.db, a);
    const bNumber = numberOf(hub.db, b);
    const repo = new SqliteMessageRepository(hub.db);
    const conversations = new Conversations(hub.db);
    const service = new MessageService({ repo, conversations, nudge: () => {}, listSessions: () => hub!.sessions.service.list({ archived: false }) });
    service.setEnabled(`W-${aNumber}`, true);
    service.setEnabled(`W-${bNumber}`, true);
    const hold = path.join(fixture.root, 'release-hold');
    const busy = await hub.sessions.service.send(b, { id: randomUUID(), text: `hold:${hold}`, kind: 'typed' });
    await until(() => deliveries(fixture, busy.turn.commandId) === 1, 'the held turn at the fake claude');
    const sent = service.send(a, { id: randomUUID(), to: `W-${bNumber}`, text: 'while working' });
    const row = repo.findById(sent.id)!;
    const d = wire(hub, repo);
    await d.kick();
    await until(() => deliveries(fixture, row.noticeId) === 1, 'the notice while working');
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified' });
    fs.writeFileSync(hold, '');
    await until(() => {
      const turn = hub!.sessions.service.detail(b).turns.find((t) => t.commandId === busy.turn.commandId);
      return turn !== undefined && turn.state === 'completed';
    }, 'the held turn to end');
    expect(deliveries(fixture, row.noticeId)).toBe(1);
  });
});
