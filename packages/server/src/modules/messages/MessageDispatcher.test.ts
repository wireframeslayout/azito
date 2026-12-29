import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SessionError } from '../sessions/Session';
import type { SessionService } from '../sessions/SessionService';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { createFixture, deliveries, destroyFixture, newConversation, startHarness, until, type Fixture, type Harness } from '../sessions/testing/sessionHarness';
import { ChatNoticeCarrier } from './ChatNoticeCarrier';
import { noticeText } from '@azito/shared';
import type { ConversationMessage } from './ConversationMessage';
import { Conversations, type ConversationTarget } from './Conversations';
import { MessageDispatcher, parseDbTime, UNREAD_IN_TERMINAL_MS, type CarryOutcome, type NoticeCarrier } from './MessageDispatcher';
import { MessageService } from './MessageService';
import { SqliteMessageRepository } from './SqliteMessageRepository';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const delivered: CarryOutcome = { outcome: 'delivered' };
const later = (reason = 'busy'): CarryOutcome => ({ outcome: 'later', reason });
const failed = (reason = 'gone'): CarryOutcome => ({ outcome: 'failed', reason });

function message(overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  const id = overrides.id ?? randomUUID();
  return {
    id, threadId: id, replyTo: null, fromNumber: 1, toNumber: 2, requestedToNumber: 2, fromName: 'W-1', body: 'the body', noticeId: randomUUID(),
    state: 'pending', reason: null, createdAt: '2026-01-01 00:00:00', notifiedAt: null, notifiedVia: null, readAt: null, ...overrides,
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
    conversations = new Conversations(db, 'linux');
    sessionsRepo = new SqliteSessionRepository(db);
    clock = 10_000;
    warnings = [];
    messages = new MessageService({
      repo, conversations, nudge: () => {}, listSessions: () => [],
    });
  });

  function makeSession(projectId = 1): { id: number; number: number } {
    const session = sessionsRepo.create({
      projectId, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: randomUUID(), cwd: '/tmp', configDir: null,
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
      commandState: () => null,
    } as unknown as Pick<SessionService, 'send' | 'turnOfCommand' | 'commandState'>;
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

  it('delivers to other targets while one send is still pending, and continues that target in order after it returns', async () => {
    const a = makeSession();
    const b = makeSession(2);
    const c = makeSession(1);
    const calls: string[] = [];
    let releaseB!: () => void;
    const bGate = new Promise<void>((resolve) => { releaseB = resolve; });
    const d = dispatcher({
      carry: async (m) => {
        calls.push(m.id);
        if (m.id === b1.id) await bGate;
        return delivered;
      },
    });
    const b1 = messages.send(a.id, { to: `W-${b.number}`, text: 'b1' });
    const b2 = messages.send(a.id, { to: `W-${b.number}`, text: 'b2' });
    const c1 = messages.send(a.id, { to: `W-${c.number}`, text: 'c1' });
    const first = d.kick();
    await until(() => repo.findById(c1.id)?.state === 'notified', 'C to be delivered while B waits');
    expect(repo.findById(b1.id)).toMatchObject({ state: 'pending' });
    expect(calls).not.toContain(b2.id);

    const c2 = messages.send(a.id, { to: `W-${c.number}`, text: 'c2' });
    const second = d.kick();
    await until(() => repo.findById(c2.id)?.state === 'notified', 'a later C message to be delivered while B still waits');
    expect(repo.findById(b1.id)).toMatchObject({ state: 'pending' });

    releaseB();
    await Promise.all([first, second]);
    expect(repo.findById(b1.id)).toMatchObject({ state: 'notified' });
    expect(repo.findById(b2.id)).toMatchObject({ state: 'notified' });
    expect(calls.filter((id) => id === b1.id || id === b2.id)).toEqual([b1.id, b2.id]);
  });

  it('wakes a target whose conversation changed during the wait when the wait is over, once', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      const a = makeSession();
      const b = makeSession(2);
      const calls: string[] = [];
      const outcomes: CarryOutcome[] = [later('working'), delivered];
      const d = new MessageDispatcher({
        repo, conversations,
        carrier: { carry: async (m) => { calls.push(m.id); return outcomes.shift() ?? delivered; } },
        warn: (m) => warnings.push(m),
        now: () => Date.now(),
      });
      const sent = messages.send(a.id, { to: `W-${b.number}`, text: 'waiting' });
      await d.kick();
      expect(calls).toEqual([sent.id]);
      expect(repo.findById(sent.id)).toMatchObject({ state: 'pending', reason: 'working' });
      await vi.advanceTimersByTimeAsync(1_000);
      d.conversationChanged(b.id);
      d.conversationChanged(b.id);
      await vi.advanceTimersByTimeAsync(3_999);
      expect(calls).toEqual([sent.id]);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual([sent.id, sent.id]);
      expect(repo.findById(sent.id)).toMatchObject({ state: 'notified' });
      d.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('wakes a target whose wait is still running when a new kick arrives', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      const a = makeSession();
      const b = makeSession(2);
      const calls: string[] = [];
      const outcomes: CarryOutcome[] = [later('working'), delivered, delivered];
      const d = new MessageDispatcher({
        repo, conversations,
        carrier: { carry: async (m) => { calls.push(m.id); return outcomes.shift() ?? delivered; } },
        warn: (m) => warnings.push(m),
        now: () => Date.now(),
      });
      const first = messages.send(a.id, { to: `W-${b.number}`, text: 'first' });
      await d.kick();
      expect(calls).toEqual([first.id]);
      const second = messages.send(a.id, { to: `W-${b.number}`, text: 'second' });
      await d.kick();
      expect(calls).toEqual([first.id]);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(calls).toEqual([first.id]);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual([first.id, first.id, second.id]);
      expect(repo.findById(first.id)).toMatchObject({ state: 'notified' });
      expect(repo.findById(second.id)).toMatchObject({ state: 'notified' });
      d.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a wake when a change arrives while a run that ends later', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      const a = makeSession();
      const b = makeSession(2);
      const calls: string[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let entered!: () => void;
      const started = new Promise<void>((resolve) => { entered = resolve; });
      const d = new MessageDispatcher({
        repo, conversations,
        carrier: {
          carry: async (m) => {
            calls.push(m.id);
            if (calls.length === 1) {
              entered();
              await gate;
              return later('working');
            }
            return delivered;
          },
        },
        warn: (m) => warnings.push(m),
        now: () => Date.now(),
      });
      const sent = messages.send(a.id, { to: `W-${b.number}`, text: 'working' });
      const first = d.kick();
      await started;
      const second = d.kick();
      release();
      await Promise.all([first, second]);
      expect(calls).toEqual([sent.id]);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(calls).toEqual([sent.id]);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual([sent.id, sent.id]);
      expect(repo.findById(sent.id)).toMatchObject({ state: 'notified' });
      d.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('looks again when its wake timer fires before the clock reaches the wait', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      let clock = 20_000;
      const a = makeSession();
      const b = makeSession(2);
      const calls: string[] = [];
      const outcomes: CarryOutcome[] = [later('working'), delivered];
      const d = new MessageDispatcher({
        repo, conversations,
        carrier: { carry: async (m) => { calls.push(m.id); return outcomes.shift() ?? delivered; } },
        warn: (m) => warnings.push(m),
        now: () => clock,
      });
      const sent = messages.send(a.id, { to: `W-${b.number}`, text: 'working' });
      await d.kick();
      expect(calls).toEqual([sent.id]);
      clock = 24_999;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls).toEqual([sent.id]);
      clock = 25_000;
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual([sent.id, sent.id]);
      expect(repo.findById(sent.id)).toMatchObject({ state: 'notified' });
      d.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads pending messages when a run starts, keeping one written after the first kick', async () => {
    const a = makeSession();
    const b = makeSession(2);
    const calls: string[] = [];
    const d = dispatcher({ carry: async (m) => { calls.push(m.id); return delivered; } });
    const first = messages.send(a.id, { to: `W-${b.number}`, text: 'first' });
    const firstKick = d.kick();
    const second = messages.send(a.id, { to: `W-${b.number}`, text: 'second' });
    const secondKick = d.kick();
    await Promise.all([firstKick, secondKick]);
    expect(calls).toEqual([first.id, second.id]);
    expect(repo.findById(first.id)).toMatchObject({ state: 'notified' });
    expect(repo.findById(second.id)).toMatchObject({ state: 'notified' });
  });

  it('does not keep waking every five seconds for a terminal window target', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      const a = makeSession();
      const b = makeSession(2);
      const calls: string[] = [];
      const d = new MessageDispatcher({
        repo, conversations,
        carrier: { carry: async (m) => { calls.push(m.id); return later('terminal_not_supported'); } },
        warn: (m) => warnings.push(m),
        now: () => Date.now(),
      });
      const sent = messages.send(a.id, { to: `W-${b.number}`, text: 'for a window' });
      await d.kick();
      expect(calls).toEqual([sent.id]);
      expect(repo.findById(sent.id)).toMatchObject({ state: 'pending', reason: 'terminal_not_supported' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toEqual([sent.id]);
      d.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a no_wake_path message pending without retrying it, without failing it later, and without holding another target', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      db.prepare(`INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
        VALUES (60, 'project', 1, 'local', 'm:60', 'Generic', 'agent', 'generic', 1)`).run();
      const a = makeSession();
      const b = makeSession(2);
      const calls: number[] = [];
      let wakesNow = false;
      const d = new MessageDispatcher({
        repo, conversations,
        carrier: {
          carry: async (m) => {
            calls.push(m.toNumber);
            if (m.toNumber !== 60) return delivered;
            return wakesNow ? delivered : later('no_wake_path');
          },
        },
        warn: (m) => warnings.push(m),
        now: () => Date.now(),
        intervalMs: 1_000,
      });
      const toGeneric = messages.send(a.id, { to: 'W-60', text: 'for generic' });
      const toChat = messages.send(a.id, { to: `W-${b.number}`, text: 'for chat' });
      d.start();
      await d.kick();
      expect(calls.filter((n) => n === b.number)).toHaveLength(1);
      expect(repo.findById(toGeneric.id)).toMatchObject({ state: 'pending', reason: 'no_wake_path' });
      expect(repo.findById(toChat.id)).toMatchObject({ state: 'notified', reason: null });
      const settled = [...calls];
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toEqual(settled);
      expect(repo.findById(toGeneric.id)).toMatchObject({ state: 'pending', reason: 'no_wake_path', notifiedAt: null });
      // When the window's harness gains a wake path, the waiting message is tried again.
      wakesNow = true;
      db.prepare("UPDATE windows SET worker_type = 'claude' WHERE id = 60").run();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(calls.filter((n) => n === 60)).toHaveLength(2);
      expect(repo.findById(toGeneric.id)).toMatchObject({ state: 'notified', reason: null });
      d.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['is gone', 'DELETE FROM windows WHERE id = 60'],
    ['was switched off', 'UPDATE windows SET messaging_enabled = 0 WHERE id = 60'],
  ])('gives every waiting message its reason at once, and fails them when the window %s', async (_name, change) => {
    db.prepare(`INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
      VALUES (60, 'project', 1, 'local', 'm:60', 'Generic', 'agent', 'generic', 1)`).run();
    const a = makeSession();
    const d = new MessageDispatcher({
      repo, conversations,
      carrier: { carry: async (m) => (conversations.resolveNumber(m.toNumber)?.enabled ? later('no_wake_path') : { outcome: 'failed', reason: 'unreachable' }) },
      warn: (m) => warnings.push(m), now: () => Date.now(), intervalMs: 60_000,
    });
    const sent = ['one', 'two', 'three'].map((text) => messages.send(a.id, { to: 'W-60', text }).id);
    await d.kick();
    expect(sent.map((id) => repo.findById(id)?.reason)).toEqual(['no_wake_path', 'no_wake_path', 'no_wake_path']);
    db.prepare(change).run();
    await d.kick();
    expect(sent.map((id) => repo.findById(id)?.state)).toEqual(['failed', 'failed', 'failed']);
  });

  it('settles a message waiting on a claude window into no_wake_path when the window becomes generic, and stops trying', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      db.prepare(`INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
        VALUES (61, 'project', 1, 'local', 'm:61', 'Changing', 'agent', 'claude', 1)`).run();
      const a = makeSession();
      const calls: string[] = [];
      let clock = 20_000;
      const d = new MessageDispatcher({
        repo, conversations,
        carrier: {
          carry: async (m) => {
            calls.push(m.id);
            const { worker_type: workerType } = db.prepare('SELECT worker_type FROM windows WHERE id = 61').get() as { worker_type: string };
            return later(workerType === 'claude' ? 'claude_not_running' : 'no_wake_path');
          },
        },
        warn: (m) => warnings.push(m),
        now: () => clock,
      });
      const sent = messages.send(a.id, { to: 'W-61', text: 'waiting for claude' });
      await d.kick();
      expect(calls).toEqual([sent.id]);
      expect(repo.findById(sent.id)).toMatchObject({ state: 'pending', reason: 'claude_not_running' });
      clock += 5_000;
      await d.kick();
      expect(calls).toEqual([sent.id, sent.id]);
      db.prepare("UPDATE windows SET worker_type = 'generic' WHERE id = 61").run();
      clock += 5_000;
      await d.kick();
      expect(calls).toEqual([sent.id, sent.id, sent.id]);
      expect(repo.findById(sent.id)).toMatchObject({ state: 'pending', reason: 'no_wake_path', notifiedAt: null });
      clock += 120_000;
      await d.kick();
      expect(calls).toEqual([sent.id, sent.id, sent.id]);
      expect(repo.findById(sent.id)).toMatchObject({ state: 'pending', reason: 'no_wake_path' });
      d.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks a terminal window notice unread_in_terminal after 60 s without sending it again, and reading clears the reason', async () => {
    db.prepare(`INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
      VALUES (50, 'project', 1, 'local', 'm:50', 'Term', 'agent', 'claude', 1)`).run();
    const a = makeSession();
    const calls: string[] = [];
    const d = dispatcher({ carry: async (m, context) => { calls.push(m.id); context?.commit('terminal'); return { outcome: 'delivered', terminal: true }; } });
    const sent = messages.send(a.id, { to: 'W-50', text: 'for the terminal' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal', reason: null });
    const at = parseDbTime(repo.findById(sent.id)!.notifiedAt!)!;
    clock = at + UNREAD_IN_TERMINAL_MS - 1;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', reason: null });
    clock = at + UNREAD_IN_TERMINAL_MS;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', reason: 'unread_in_terminal' });
    expect(calls).toEqual([sent.id]);
    clock += 120_000;
    await d.kick();
    expect(calls).toEqual([sent.id]);
    messages.readByNumber('W-50', sent.id);
    expect(repo.findById(sent.id)).toMatchObject({ state: 'read', reason: null });
    d.stop();
  });

  it('does not mark a headless chat as unread_in_terminal', async () => {
    const a = makeSession();
    const b = makeSession(2);
    const d = dispatcher({ carry: async () => ({ outcome: 'delivered' }) });
    const sent = messages.send(a.id, { to: `W-${b.number}`, text: 'for a chat' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'chat' });
    const at = parseDbTime(repo.findById(sent.id)!.notifiedAt!)!;
    clock = at + UNREAD_IN_TERMINAL_MS + 1_000;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', reason: null });
    d.stop();
  });

  it('does not watch a message recorded as reaching a chat, even when its number names a terminal window', async () => {
    db.prepare(`INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
      VALUES (53, 'project', 1, 'local', 'm:53', 'Term', 'agent', 'claude', 1)`).run();
    const a = makeSession();
    const d = dispatcher({ carry: async (_m, context) => { context?.commit('chat'); return { outcome: 'delivered' }; } });
    const sent = messages.send(a.id, { to: 'W-53', text: 'through the chat' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'chat' });
    clock = parseDbTime(repo.findById(sent.id)!.notifiedAt!)! + UNREAD_IN_TERMINAL_MS + 1_000;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', reason: null });
    d.stop();
  });

  it('keeps a message committed to the terminal and never sends it again after a restart', async () => {
    db.prepare(`INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
      VALUES (50, 'project', 1, 'local', 'm:50', 'Term', 'agent', 'claude', 1)`).run();
    const a = makeSession();
    const calls: string[] = [];
    const d1 = dispatcher({ carry: async (m, context) => {
      calls.push(m.id);
      expect(context?.commit('terminal')).toBe(true);
      return later('socket_error');
    } });
    const sent = messages.send(a.id, { to: 'W-50', text: 'once' });
    await d1.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal', reason: null });
    expect(repo.pending()).toEqual([]);
    const d2 = dispatcher({ carry: async (m) => { calls.push(m.id); return { outcome: 'delivered', terminal: true }; } });
    await d2.kick();
    expect(calls).toEqual([sent.id]);
    clock = parseDbTime(repo.findById(sent.id)!.notifiedAt!)! + UNREAD_IN_TERMINAL_MS;
    await d2.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', reason: 'unread_in_terminal' });
    expect(calls).toEqual([sent.id]);
    d1.stop();
    d2.stop();
  });

  it('keeps the 60 s watch when a CLI chat goes back to a headless chat, and sends the notice only once', async () => {
    db.prepare(`INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
      VALUES (51, 'project', 1, 'local', 'm:51', 'CLI', 'agent', 'claude', 1)`).run();
    const a = makeSession();
    const b = makeSession(2);
    db.prepare('UPDATE sessions SET window_id = 51, messaging_enabled = 1 WHERE id = ?').run(b.id);
    const calls: string[] = [];
    const d = dispatcher({ carry: async (m, context) => {
      calls.push(m.id);
      context?.commit('terminal');
      return { outcome: 'delivered', terminal: true };
    } });
    const sent = messages.send(a.id, { to: `W-${b.number}`, text: 'for the CLI' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal', reason: null });
    // Within the 60 seconds the conversation returns to the hub chat: its CLI window is gone.
    db.prepare('UPDATE sessions SET window_id = NULL WHERE id = ?').run(b.id);
    db.prepare('DELETE FROM windows WHERE id = 51').run();
    const at = parseDbTime(repo.findById(sent.id)!.notifiedAt!)!;
    clock = at + UNREAD_IN_TERMINAL_MS - 1;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', reason: null });
    clock = at + UNREAD_IN_TERMINAL_MS;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', reason: 'unread_in_terminal' });
    expect(calls).toEqual([sent.id]);
    d.stop();
  });

  it('keeps the 60 s watch when the terminal window row is deleted before the time is up', async () => {
    db.prepare(`INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
      VALUES (52, 'project', 1, 'local', 'm:52', 'Term', 'agent', 'claude', 1)`).run();
    const a = makeSession();
    const calls: string[] = [];
    const d = dispatcher({ carry: async (m, context) => {
      calls.push(m.id);
      context?.commit('terminal');
      return { outcome: 'delivered', terminal: true };
    } });
    const sent = messages.send(a.id, { to: 'W-52', text: 'for the window' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal', reason: null });
    db.prepare('DELETE FROM windows WHERE id = 52').run();
    clock = parseDbTime(repo.findById(sent.id)!.notifiedAt!)! + UNREAD_IN_TERMINAL_MS;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', reason: 'unread_in_terminal' });
    expect(calls).toEqual([sent.id]);
    d.stop();
  });

  it('keeps the 60 s watch across a restart, schedules it from the DB time and clears it on stop', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse('2026-01-01T00:00:30Z'));
      db.prepare(`INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
        VALUES (50, 'project', 1, 'local', 'm:50', 'Term', 'agent', 'claude', 1)`).run();
      const a = makeSession();
      const insertNotified = (notifiedAt: string): string => {
        const id = randomUUID();
        repo.insert({
          id, threadId: id, replyTo: null, fromNumber: a.number, toNumber: 50, requestedToNumber: 50, fromName: 'W-1',
          body: 'x', noticeId: randomUUID(), state: 'notified', reason: null,
        });
        db.prepare("UPDATE conversation_messages SET notified_at = ?, notified_via = 'terminal' WHERE id = ?").run(notifiedAt, id);
        return id;
      };
      const first = insertNotified('2026-01-01 00:00:00');
      const d = new MessageDispatcher({
        repo, conversations, carrier: { carry: async () => ({ outcome: 'delivered' }) },
        warn: (m) => warnings.push(m), now: () => Date.now(),
      });
      d.start();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(repo.findById(first)).toMatchObject({ state: 'notified', reason: null });
      await vi.advanceTimersByTimeAsync(1);
      expect(repo.findById(first)).toMatchObject({ state: 'notified', reason: 'unread_in_terminal' });
      d.stop();

      const second = insertNotified('2026-01-01 00:01:00');
      const stopped = new MessageDispatcher({
        repo, conversations, carrier: { carry: async () => ({ outcome: 'delivered' }) },
        warn: (m) => warnings.push(m), now: () => Date.now(),
      });
      stopped.start();
      stopped.stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(repo.findById(second)).toMatchObject({ state: 'notified', reason: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not start a delivery after stop and clears a scheduled wake', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      const a = makeSession();
      const b = makeSession(2);
      const calls: string[] = [];
      const d = new MessageDispatcher({
        repo, conversations,
        carrier: { carry: async (m) => { calls.push(m.id); return later('working'); } },
        warn: (m) => warnings.push(m),
        now: () => Date.now(),
      });
      const sent = messages.send(a.id, { to: `W-${b.number}`, text: 'waiting' });
      await d.kick();
      vi.setSystemTime(21_000);
      d.conversationChanged(b.id);
      d.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls).toEqual([sent.id]);
      await d.kick();
      expect(calls).toEqual([sent.id]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ChatNoticeCarrier', () => {
  function harness(
    targets: Record<number, ConversationTarget>,
    enabled: Set<string>,
    send: (sessionId: number, message: { id: string; text: string; kind: string }) => Promise<unknown>,
    commandState: (commandId: string) => string | null = () => null,
  ) {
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
        commandState,
      }) as unknown as Pick<SessionService, 'send' | 'turnOfCommand' | 'commandState'>,
      warn: (m) => warnings.push(m),
    });
    return { carrier, warnings, sent: () => sent };
  }

  const sessionTarget = (id: number, archivedAt: string | null = null): ConversationTarget => ({
    kind: 'session', asksPermission: false, id, number: id, title: null, archivedAt, projectId: 1, project: 'p', serverName: 'local', owner: 'chat',
    harnessSessionId: '00000000-0000-0000-0000-000000000000', cliSessionId: null, configDir: null, cliConfigDir: null, windowId: null,
    enabled: true, wakePath: 'claude_socket',
  });
  // It never passes: trying again would go on for as long as the hub runs.
  it('gives up a notice to a conversation of a harness this version does not have', async () => {
    const { carrier } = harness({ 2: sessionTarget(2) }, new Set(['session:2']), async () => {
      throw new SessionError(409, 'harness_unsupported', 'no');
    });
    await expect(carrier.carry({ toNumber: 2, fromNumber: 3, id: 1, noticeId: 'n' } as never))
      .resolves.toEqual({ outcome: 'failed', reason: 'harness_unsupported' });
  });

  const windowTarget = (id: number): ConversationTarget => ({
    kind: 'window', id, number: id, label: null, project: 'p', serverName: 'local', windowType: 'agent', workerType: 'claude',
    configDir: null, agentSessionId: null, enabled: true, wakePath: 'claude_socket', canMessage: true,
  });
  const ok = async () => ({ turn: { state: 'completed' } });

  it('sends the fixed notice line with the notice id and kind, never the message body', async () => {
    const { carrier, sent } = harness({ 1: sessionTarget(1), 2: sessionTarget(2) }, new Set(['session:1', 'session:2']), ok);
    const m = message({ body: 'private body', fromNumber: 1, toNumber: 2 });
    expect(await carrier.carry(m)).toEqual(delivered);
    expect(sent()).toEqual({ sessionId: 2, message: { id: m.noticeId, text: noticeText(1, m.id), kind: 'notice' } });
    expect(sent()!.message.text).not.toContain(m.body);
  });

  it('answers later until claude has the notice, then delivered; a failed turn is failed with its reason', async () => {
    const targets = { 1: sessionTarget(1), 2: sessionTarget(2) };
    const enabled = new Set(['session:1', 'session:2']);
    const accepted = async () => ({ turn: { state: 'accepted' } });
    const recorded = harness(targets, enabled, accepted, () => 'sent');
    expect(await recorded.carrier.carry(message())).toEqual(later('not_delivered_yet'));
    const received = harness(targets, enabled, accepted, () => 'received');
    expect(await received.carrier.carry(message())).toEqual(delivered);
    const started = harness(targets, enabled, async () => ({ turn: { state: 'running' } }));
    expect(await started.carrier.carry(message())).toEqual(delivered);
    const failedTurn = harness(targets, enabled, async () => ({ turn: { state: 'failed', reason: 'start_failed' } }), () => 'sent');
    expect(await failedTurn.carrier.carry(message())).toEqual(failed('start_failed'));
    const unknown = harness(targets, enabled, async () => ({ turn: { state: 'broken', reason: 'delivery_unknown: claude cannot start', startedAt: null } }), () => 'received');
    expect(await unknown.carrier.carry(message())).toEqual(failed('delivery_unknown: claude cannot start'));
    const neverStarted = harness(targets, enabled, async () => ({ turn: { state: 'broken', reason: 'claude_exited: not logged in', startedAt: null } }), () => 'received');
    expect(await neverStarted.carrier.carry(message())).toEqual(failed('claude_exited: not logged in'));
    const ended = harness(targets, enabled, async () => ({ turn: { state: 'broken', reason: 'claude_exited: crashed', startedAt: '2026-01-01 00:00:01' } }), () => 'received');
    expect(await ended.carrier.carry(message())).toEqual(delivered);
  });

  it('answers terminal targets later; missing, archived or switched-off conversations failed', async () => {
    const targets: Record<number, ConversationTarget> = {
      1: sessionTarget(1), 2: sessionTarget(2), 3: sessionTarget(3, '2026-01-01 00:00:00'), 50: windowTarget(50),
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

// Starts runners the POSIX way and ends a hub role with SIGKILL, like sessionFaults.test.ts (left out on Windows by vitest.windowsExclude.ts).
describe.skipIf(process.platform === 'win32')('delivery through sessions (hub restarts)', () => {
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

  const tsx = pathToFileURL(require.resolve('tsx')).href;

  async function recordNoticeInDyingHub(
    h: Harness,
    message: { id: string; noticeId: string; fromNumber: number; toNumber: number; body: string },
    sessionId: number,
    step: string,
  ): Promise<void> {
    const repo = new SqliteMessageRepository(h.db);
    repo.insert({
      id: message.id, threadId: message.id, replyTo: null, fromNumber: message.fromNumber, toNumber: message.toNumber,
      requestedToNumber: message.toNumber, fromName: `W-${message.fromNumber}`, body: message.body, noticeId: message.noticeId,
      state: 'pending', reason: null,
    });
    h.close();
    const role = path.join(__dirname, '../sessions/testing/hubRole.ts');
    const child = spawn(process.execPath, [
      '--import', tsx, role, JSON.stringify(fixture), String(sessionId), message.noticeId,
      noticeText(message.fromNumber, message.id), step, 'notice',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const signal = await new Promise((resolve) => child.on('exit', (_code, sig) => resolve(sig)));
    expect(signal, stderr).toBe('SIGKILL');
  }

  it('hands a notice to claude once when the hub stops after claude received it and before the ledger is written', async () => {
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
    const hold = path.join(fixture.root, 'release-before-handoff');
    const busy = await hub.sessions.service.send(b, { id: randomUUID(), text: `hold:${hold}`, kind: 'typed' });
    await until(() => deliveries(fixture, busy.turn.commandId) === 1, 'the held turn at the fake claude');
    const id = randomUUID();
    const noticeId = randomUUID();
    repo.insert({
      id, threadId: id, replyTo: null, fromNumber: aNumber, toNumber: bNumber, requestedToNumber: bNumber, fromName: `W-${aNumber}`,
      body: 'already handed over', noticeId, state: 'pending', reason: null,
    });
    const beforeLedger = vi.spyOn(repo, 'markNotified').mockImplementationOnce(() => {
      // The hub stops here: claude has the notice, the ledger still says pending.
      hub!.close();
      hub = null;
      return false;
    });
    const carrier = new ChatNoticeCarrier({ conversations, sessions: () => hub!.sessions.service, warn: () => {} });
    const d = new MessageDispatcher({ repo, conversations, carrier, warn: () => {} });
    await d.kick();
    expect(beforeLedger).toHaveBeenCalledTimes(1);
    expect(deliveries(fixture, noticeId)).toBe(1);
    hub = await start();
    const repo2 = new SqliteMessageRepository(hub.db);
    expect(repo2.findById(id)).toMatchObject({ state: 'pending' });
    const d2 = wire(hub, repo2);
    await d2.kick();
    expect(repo2.findById(id)).toMatchObject({ state: 'notified', notifiedAt: expect.any(String) });
    expect(deliveries(fixture, noticeId)).toBe(1);
    expect(hub.sessions.service.detail(b).turns.filter((t) => t.commandId === noticeId)).toHaveLength(1);
    fs.writeFileSync(hold, '');
    await until(() => hub!.sessions.service.detail(b).turns.find((t) => t.commandId === busy.turn.commandId)?.state === 'completed', 'the held turn to end');
    beforeLedger.mockRestore();
  });

  it('fails the ledger with the reason when the hub stopped before claude got the notice and its start fails on restart', async () => {
    hub = await start();
    const a = await newConversation(hub.sessions, fixture);
    const b = await newConversation(hub.sessions, fixture);
    const aNumber = numberOf(hub.db, a);
    const bNumber = numberOf(hub.db, b);
    hub.db.prepare('UPDATE sessions SET messaging_enabled = 1 WHERE id IN (?, ?)').run(a, b);
    const id = randomUUID();
    const noticeId = randomUUID();
    await recordNoticeInDyingHub(hub, { id, noticeId, fromNumber: aNumber, toNumber: bNumber, body: 'not handed over' }, b, 'afterRecord');
    hub = null;
    fs.writeFileSync(fixture.fakeClaude, "process.stderr.write('claude cannot start here\\n');\nprocess.exit(1);\n");
    hub = await start();
    const turnOf = () => hub!.sessions.service.detail(b).turns.find((t) => t.commandId === noticeId);
    await until(() => {
      const turn = turnOf();
      return turn !== undefined && turn.state !== 'accepted' && turn.state !== 'running';
    }, 'the notice turn to end in failure');
    const turn = turnOf();
    expect(['failed', 'broken']).toContain(turn!.state);
    const repo = new SqliteMessageRepository(hub.db);
    const d = wire(hub, repo);
    await d.kick();
    expect(repo.findById(id)).toMatchObject({ state: 'failed', reason: expect.stringMatching(/Claude Code|claude|start/i) });
    expect(repo.findById(id)!.reason).toBe(turn!.reason);
    expect(deliveries(fixture, noticeId)).toBe(0);
  });

  it('keeps the notice pending when kicked before recovery, then fails it after recovery and a kick', async () => {
    hub = await start();
    const a = await newConversation(hub.sessions, fixture);
    const b = await newConversation(hub.sessions, fixture);
    const aNumber = numberOf(hub.db, a);
    const bNumber = numberOf(hub.db, b);
    hub.db.prepare('UPDATE sessions SET messaging_enabled = 1 WHERE id IN (?, ?)').run(a, b);
    const id = randomUUID();
    const noticeId = randomUUID();
    await recordNoticeInDyingHub(hub, { id, noticeId, fromNumber: aNumber, toNumber: bNumber, body: 'not handed over' }, b, 'afterRecord');
    hub = null;
    fs.writeFileSync(fixture.fakeClaude, "process.stderr.write('claude cannot start here\\n');\nprocess.exit(1);\n");
    hub = await startHarness(fixture, { recover: false });
    const repo = new SqliteMessageRepository(hub.db);
    const conversations = new Conversations(hub.db);
    let clock = 1_000_000;
    const carrier = new ChatNoticeCarrier({ conversations, sessions: () => hub!.sessions.service, warn: () => {} });
    const d = new MessageDispatcher({ repo, conversations, carrier, warn: () => {}, now: () => clock });
    await d.kick();
    expect(repo.findById(id)).toMatchObject({ state: 'pending' });
    await hub.sessions.recover();
    const turnOf = () => hub!.sessions.service.detail(b).turns.find((t) => t.commandId === noticeId);
    await until(() => {
      const turn = turnOf();
      return turn !== undefined && turn.state !== 'accepted' && turn.state !== 'running';
    }, 'the notice turn to end in failure');
    clock += 6_000;
    await d.kick();
    const turn = turnOf()!;
    expect(repo.findById(id)).toMatchObject({ state: 'failed', reason: turn.reason });
    expect(deliveries(fixture, noticeId)).toBe(0);
    d.stop();
  });

  it('delivers the notice once and marks it notified when the hub stopped before claude got it and its start succeeds on restart', async () => {
    hub = await start();
    const a = await newConversation(hub.sessions, fixture);
    const b = await newConversation(hub.sessions, fixture);
    const aNumber = numberOf(hub.db, a);
    const bNumber = numberOf(hub.db, b);
    hub.db.prepare('UPDATE sessions SET messaging_enabled = 1 WHERE id IN (?, ?)').run(a, b);
    const id = randomUUID();
    const noticeId = randomUUID();
    await recordNoticeInDyingHub(hub, { id, noticeId, fromNumber: aNumber, toNumber: bNumber, body: 'not handed over' }, b, 'afterRecord');
    hub = null;
    hub = await start();
    const repo = new SqliteMessageRepository(hub.db);
    const d = wire(hub, repo);
    await d.kick();
    expect(repo.findById(id)).toMatchObject({ state: 'notified', reason: null, notifiedAt: expect.any(String) });
    await until(() => deliveries(fixture, noticeId) === 1, 'the notice at the fake claude');
    await d.kick();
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
