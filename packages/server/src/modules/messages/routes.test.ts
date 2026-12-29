import Fastify, { type FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import type { AuditLogEntry } from '../../shared/audit/AuditLogRepository';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import type { SessionView } from '../sessions/SessionService';
import { formatNumber } from './ConversationMessage';
import { Conversations } from './Conversations';
import { MessageService } from './MessageService';
import { SqliteMessageRepository } from './SqliteMessageRepository';
import messagesRoutes from './routes';

let db: SqliteDatabase;
let service: MessageService;
let app: FastifyInstance;
let entries: AuditLogEntry[];
let resolvePane: (server: string, pane: string) => { windowId: number; ordinal: number } | null;
let resolveServerName: (name: string) => string;
let activity: Map<number, string>;

function makeSession(projectId = 1, title: string | null = null): { id: number; number: number } {
  const sessions = new SqliteSessionRepository(db);
  const session = sessions.create({
    projectId, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: randomUUID(), cwd: '/tmp', configDir: null,
    model: null, effort: null, permissionMode: 'bypassPermissions',
  });
  if (title !== null) sessions.update(session.id, { title, model: null, effort: null, permissionMode: 'bypassPermissions' });
  return { id: session.id, number: session.number };
}

function makeWindow(id: number, workerType = 'claude', enabled = true): void {
  db.prepare(`
    INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
    VALUES (?, 'project', 1, 'local', ?, ?, 'agent', ?, ?)
  `).run(id, `m:${id}`, `Term ${id}`, workerType, enabled ? 1 : 0);
}

function enableSessions(...ids: number[]): void {
  for (const id of ids) db.prepare('UPDATE sessions SET messaging_enabled = 1 WHERE id = ?').run(id);
}

beforeEach(async () => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p'), (2, 'q')").run();
  entries = [];
  activity = new Map();
  const repo = new SqliteMessageRepository(db);
  const conversations = new Conversations(db, 'linux');
  service = new MessageService({
    repo, conversations, nudge: () => {}, listSessions: () => [...activity.keys()].map((id) => ({ id, activity: activity.get(id)! } as SessionView)),
  });
  resolvePane = () => null;
  resolveServerName = (name: string) => name;
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    if (request.headers['x-test-read'] === '1') request.principal = { class: 'client', id: 1, scope: 'read' };
    else request.principal = request.headers['x-test-task'] === '1' ? { class: 'task', id: 1 } : { class: 'operator' };
  });
  await app.register(messagesRoutes, {
    messages: service,
    paneHandleResolver: { resolveWindowByPaneHandle: async (server: string, pane: string) => resolvePane(server, pane) as never },
    resolveServerName: (name: string) => resolveServerName(name),
    auditLogService: { record: (entry: AuditLogEntry) => { entries.push(entry); } },
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe('messages routes', () => {
  it('serves the overview, taking since with an offset', async () => {
    makeWindow(50);
    const ok = await app.inject({ method: 'GET', url: `/api/messages/overview?${new URLSearchParams({ number: 'W-50', since: '2026-01-16T00:00:00+09:00' })}` });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ number: 'W-50', countSince: 0, peers: [] });
  });

  it('takes ids as a comma-separated list and refuses wrong queries', async () => {
    makeWindow(50);
    const ids = (count: number): string => Array.from({ length: count }, () => randomUUID()).join(',');
    expect((await app.inject({ method: 'GET', url: `/api/messages?number=W-50&with=W-9&ids=${ids(100)}` })).statusCode).toBe(200);
    for (const url of [
      `/api/messages?number=W-50&ids=${ids(101)}`, '/api/messages?number=W-50&ids=', '/api/messages?number=W-50&ids=abc',
      '/api/messages?number=W-50&with=9', '/api/messages/overview?number=W-50', '/api/messages/overview?number=W-50&since=today',
    ]) {
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(400);
    }
  });

  it('refuses the list and the overview to a task key and to a read-only device', async () => {
    makeWindow(50);
    for (const header of ['x-test-task', 'x-test-read']) {
      for (const url of ['/api/messages?number=W-50', '/api/messages/overview?number=W-50&since=2026-01-15T15:00:00.000Z']) {
        expect((await app.inject({ method: 'GET', url, headers: { [header]: '1' } })).statusCode, `${header} ${url}`).toBe(403);
      }
    }
  });

  it('whoami resolves a pane to its window and refuses an unknown pane', async () => {
    makeWindow(50);
    resolvePane = (server, pane) => (server === 'local' && pane === '1' ? { windowId: 50, ordinal: 1 } : null);
    const ok = await app.inject({ method: 'GET', url: '/api/messages/whoami?server=local&pane=1' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ number: 'W-50', kind: 'terminal', name: 'Term 50', project: 'p', enabled: true });
    const missing = await app.inject({ method: 'GET', url: '/api/messages/whoami?server=local&pane=2' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'conversation_not_found' });
  });

  it('whoami refuses a split pane, which has no number of its own', async () => {
    makeWindow(50);
    resolvePane = (server, pane) => (server === 'local' && pane === '2' ? { windowId: 50, ordinal: 2 } : null);
    const split = await app.inject({ method: 'GET', url: '/api/messages/whoami?server=local&pane=2' });
    expect(split.statusCode).toBe(404);
    expect(split.json()).toMatchObject({ code: 'pane_has_no_number', error: '分けたペインからは使えません' });
  });

  it('whoami resolves a server alias before looking up the pane', async () => {
    makeWindow(50);
    resolveServerName = (name) => (name === 'old-local' ? 'local' : name);
    const seen: string[] = [];
    resolvePane = (server, pane) => {
      seen.push(server);
      return server === 'local' && pane === '1' ? { windowId: 50, ordinal: 1 } : null;
    };
    const res = await app.inject({ method: 'GET', url: '/api/messages/whoami?server=old-local&pane=1' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ number: 'W-50' });
    expect(seen).toEqual(['local']);
  });

  it('whoami requires server and pane and an operator', async () => {
    const bad = await app.inject({ method: 'GET', url: '/api/messages/whoami?server=local' });
    expect(bad.statusCode).toBe(400);
    const denied = await app.inject({ method: 'GET', url: '/api/messages/whoami?server=local&pane=1', headers: { 'x-test-task': '1' } });
    expect(denied.statusCode).toBe(403);
  });

  it('peers lists what a numbered conversation can write to', async () => {
    const a = makeSession(1, 'Alpha');
    enableSessions(a.id);
    activity.set(a.id, 'idle');
    makeWindow(60);
    const res = await app.inject({ method: 'GET', url: '/api/messages/peers?as=W-60' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ number: formatNumber(a.number), kind: 'chat', name: 'Alpha', project: 'p', activity: 'idle', harness: 'claude', wakes: true }]);
  });

  it('send, read and reply work from and to a terminal window, auditing only numbers and text length', async () => {
    makeWindow(61);
    const b = makeSession(2, 'Beta');
    enableSessions(b.id);
    activity.set(b.id, 'idle');

    const sent = await app.inject({ method: 'POST', url: '/api/messages', payload: { from: 'W-61', to: `W-${b.number}`, text: 'secret body' } });
    expect(sent.statusCode).toBe(200);
    const sentBody = sent.json() as { id: string; state: string; wakes: boolean };
    expect(sentBody).toMatchObject({ state: 'pending', wakes: true });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorClass: 'operator', event: 'message.sent', detail: { from: 'W-61', to: `W-${b.number}`, textLength: 11 } });
    expect(JSON.stringify(entries[0])).not.toContain('secret body');

    // An idempotent retry with the same id writes no second row and no second audit entry.
    const retry = await app.inject({
      method: 'POST', url: '/api/messages', payload: { from: 'W-61', to: `W-${b.number}`, text: 'secret body', id: sentBody.id },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ id: sentBody.id, state: 'pending', wakes: true });
    expect(entries).toHaveLength(1);

    const read = await app.inject({ method: 'POST', url: `/api/messages/${sentBody.id}/read`, payload: { as: `W-${b.number}` } });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ id: sentBody.id, from: { number: 'W-61', name: 'Term 61' }, text: 'secret body' });

    const reply = await app.inject({ method: 'POST', url: `/api/messages/${sentBody.id}/reply`, payload: { from: `W-${b.number}`, text: 'answer' } });
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toMatchObject({ state: 'pending', wakes: true });
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ event: 'message.sent', detail: { from: `W-${b.number}`, to: 'W-61', textLength: 6 } });
  });

  it('inbox lists only unread messages without the body, validates its input and refuses a non-operator', async () => {
    makeWindow(63, 'generic');
    const b = makeSession(2, 'Beta');
    enableSessions(b.id);
    const first = await app.inject({ method: 'POST', url: '/api/messages', payload: { from: `W-${b.number}`, to: 'W-63', text: 'first secret' } });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ state: 'pending', wakes: false });
    const second = await app.inject({ method: 'POST', url: '/api/messages', payload: { from: `W-${b.number}`, to: 'W-63', text: 'second secret' } });
    const firstId = (first.json() as { id: string }).id;
    const secondId = (second.json() as { id: string }).id;

    const inbox = await app.inject({ method: 'GET', url: '/api/messages/inbox?as=W-63' });
    expect(inbox.statusCode).toBe(200);
    expect(inbox.json()).toEqual([
      { id: secondId, from: { number: formatNumber(b.number), name: 'Beta' }, sentAt: expect.any(String) },
      { id: firstId, from: { number: formatNumber(b.number), name: 'Beta' }, sentAt: expect.any(String) },
    ]);
    expect(inbox.body).not.toContain('secret');

    const read = await app.inject({ method: 'POST', url: `/api/messages/${firstId}/read`, payload: { as: 'W-63' } });
    expect(read.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/messages/inbox?as=W-63' })).json()).toHaveLength(1);

    const bad = await app.inject({ method: 'GET', url: '/api/messages/inbox?as=bad' });
    expect(bad.statusCode).toBe(400);
    const missing = await app.inject({ method: 'GET', url: '/api/messages/inbox?as=W-999' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'conversation_not_found' });
    const denied = await app.inject({ method: 'GET', url: '/api/messages/inbox?as=W-63', headers: { 'x-test-task': '1' } });
    expect(denied.statusCode).toBe(403);
  });

  it('puts restartNeeded on the enabled switch: true on enabling, false on disabling', async () => {
    makeWindow(62, 'claude', false);
    const on = await app.inject({ method: 'PUT', url: '/api/messages/enabled', payload: { number: 'W-62', enabled: true } });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toEqual({ number: 'W-62', enabled: true, restartNeeded: true });
    const off = await app.inject({ method: 'PUT', url: '/api/messages/enabled', payload: { number: 'W-62', enabled: false } });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toEqual({ number: 'W-62', enabled: false, restartNeeded: false });
  });

  it('answers a bad message with its code and refuses a non-operator', async () => {
    const bad = await app.inject({ method: 'POST', url: '/api/messages', payload: { from: 'W-999', to: 'W-1', text: 'hi' } });
    expect(bad.statusCode).toBe(404);
    expect(bad.json()).toMatchObject({ code: 'conversation_not_found' });
    const denied = await app.inject({ method: 'POST', url: '/api/messages', payload: { from: 'W-999', to: 'W-1', text: 'hi' }, headers: { 'x-test-task': '1' } });
    expect(denied.statusCode).toBe(403);
  });
});
