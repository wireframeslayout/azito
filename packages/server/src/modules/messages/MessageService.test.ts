import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import type { SessionView } from '../sessions/SessionService';
import { MESSAGE_BODY_MAX, MESSAGE_NOTICE_TEXT, MessageError, formatNumber } from './ConversationMessage';
import { Conversations } from './Conversations';
import { MessageService } from './MessageService';
import { SqliteMessageRepository } from './SqliteMessageRepository';

let db: SqliteDatabase;
let repo: SqliteMessageRepository;
let conversations: Conversations;
let service: MessageService;
let sessionsRepo: SqliteSessionRepository;
let nudges: number;
let activity: Map<number, string>;

const view = (id: number): SessionView => ({ id, activity: (activity.get(id) ?? 'idle') } as SessionView);

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p'), (2, 'q')").run();
  repo = new SqliteMessageRepository(db);
  conversations = new Conversations(db, 'linux');
  sessionsRepo = new SqliteSessionRepository(db);
  nudges = 0;
  activity = new Map();
  service = new MessageService({
    repo,
    conversations,
    nudge: () => { nudges += 1; },
    listSessions: () => [...activity.keys(), 999].map(view),
  });
});

function makeSession(projectId = 1, title: string | null = null): { id: number; number: number } {
  const session = sessionsRepo.create({
    projectId, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: randomUUID(), cwd: '/tmp', configDir: null,
    model: null, effort: null, permissionMode: 'bypassPermissions',
  });
  if (title !== null) sessionsRepo.update(session.id, { title, model: null, effort: null, permissionMode: 'bypassPermissions' });
  return { id: session.id, number: session.number };
}

function enable(...ids: number[]): void {
  for (const id of ids) db.prepare('UPDATE sessions SET messaging_enabled = 1 WHERE id = ?').run(id);
}

function errorOf(work: () => unknown): MessageError {
  try {
    work();
  } catch (err) {
    if (err instanceof MessageError) return err;
    throw err;
  }
  throw new Error('expected a MessageError');
}

describe('peers', () => {
  it('lists the other enabled chats with the W-number message_send takes, their name, project and activity', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    const off = makeSession(1, 'Off');
    const archived = makeSession(1, 'Gone');
    enable(a.id, b.id, archived.id);
    db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = ?").run(archived.id);
    activity.set(b.id, 'running');
    expect(service.peers(a.id)).toEqual([
      { number: formatNumber(b.number), kind: 'chat', name: 'Beta', project: 'q', activity: 'running', harness: 'claude', wakes: true },
    ]);
    expect(off.id).toBeGreaterThan(0);
  });

  it('does not list the conversation of a workflow step', () => {
    const a = makeSession(1, 'Alpha');
    const step = makeSession(1, 'Step');
    enable(a.id, step.id);
    activity.set(step.id, 'running');
    db.prepare('UPDATE sessions SET for_step = 1 WHERE id = ?').run(step.id);
    expect(service.peers(a.id)).toEqual([]);
  });

  it('names a chat that has no title by its W-number, and gives nothing when this chat is off', () => {
    const a = makeSession();
    const b = makeSession(2);
    enable(a.id, b.id);
    activity.set(b.id, 'idle');
    expect(service.peers(a.id)).toEqual([
      { number: formatNumber(b.number), kind: 'chat', name: formatNumber(b.number), project: 'q', activity: 'idle', harness: 'claude', wakes: true },
    ]);
    db.prepare('UPDATE sessions SET messaging_enabled = 0 WHERE id = ?').run(a.id);
    expect(service.peers(a.id)).toEqual([]);
  });
});

describe('send', () => {
  it('writes a pending message with the sender name at send time and nudges delivery', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    const id = randomUUID();
    const sent = service.send(a.id, { id, to: `W-${b.number}`, text: 'hello' });
    expect(sent).toEqual({ id, state: 'pending', wakes: true });
    expect(nudges).toBe(1);
    expect(repo.findById(id)).toMatchObject({
      id, threadId: id, replyTo: null, fromNumber: a.number, toNumber: b.number, requestedToNumber: b.number, fromName: 'Alpha', body: 'hello', state: 'pending', reason: null, notifiedAt: null, readAt: null,
    });
    expect(repo.findById(id)!.noticeId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('takes only the W-n form and knows a conversation that is not there or is archived', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    expect(errorOf(() => service.send(a.id, { to: '587', text: 'x' }))).toMatchObject({ status: 400, code: 'invalid_number' });
    expect(errorOf(() => service.send(a.id, { to: 'W-0', text: 'x' }))).toMatchObject({ status: 400, code: 'invalid_number' });
    expect(errorOf(() => service.send(a.id, { to: 'W-9999', text: 'x' }))).toMatchObject({ status: 404, code: 'conversation_not_found' });
    db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = ?").run(b.id);
    expect(errorOf(() => service.send(a.id, { to: `W-${b.number}`, text: 'x' }))).toMatchObject({ status: 404, code: 'conversation_not_found' });
  });

  it('refuses a chat that cannot send or receive because messaging is off, and a message to itself', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    expect(errorOf(() => service.send(a.id, { to: `W-${a.number}`, text: 'self' }))).toMatchObject({ status: 400, code: 'to_self' });
    db.prepare('UPDATE sessions SET messaging_enabled = 0 WHERE id = ?').run(b.id);
    expect(errorOf(() => service.send(a.id, { to: `W-${b.number}`, text: 'x' }))).toMatchObject({ status: 409, code: 'messaging_off' });
    enable(b.id);
    db.prepare('UPDATE sessions SET messaging_enabled = 0 WHERE id = ?').run(a.id);
    expect(errorOf(() => service.send(a.id, { to: `W-${b.number}`, text: 'x' }))).toMatchObject({ status: 409, code: 'messaging_off' });
    expect(nudges).toBe(0);
  });

  it('accepts 1 to 64,000 characters and refuses an empty or longer body', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    expect(errorOf(() => service.send(a.id, { to: `W-${b.number}`, text: '' }))).toMatchObject({ status: 400, code: 'invalid_body' });
    expect(errorOf(() => service.send(a.id, { to: `W-${b.number}`, text: 'x'.repeat(MESSAGE_BODY_MAX + 1) }))).toMatchObject({ status: 400, code: 'invalid_body' });
    expect(service.send(a.id, { to: `W-${b.number}`, text: 'x'.repeat(MESSAGE_BODY_MAX) }).state).toBe('pending');
  });

  it('takes the same id once, returns its state again, and refuses another content under it', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    const id = randomUUID();
    expect(service.send(a.id, { id, to: `W-${b.number}`, text: 'first' })).toEqual({ id, state: 'pending', wakes: true });
    repo.markNotified(id, 'chat');
    expect(service.send(a.id, { id, to: `W-${b.number}`, text: 'first' })).toEqual({ id, state: 'notified', wakes: true });
    expect(errorOf(() => service.send(a.id, { id, to: `W-${b.number}`, text: 'second' }))).toMatchObject({ status: 409, code: 'id_reused' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM conversation_messages').get() as { n: number }).n).toBe(1);
    expect(nudges).toBe(1);
  });

  it('answers a retry of an accepted id as already taken even after messaging is off or either chat is archived', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    const sendId = randomUUID();
    expect(service.send(a.id, { id: sendId, to: `W-${b.number}`, text: 'first' })).toEqual({ id: sendId, state: 'pending', wakes: true });
    repo.markNotified(sendId, 'chat');
    db.prepare('UPDATE sessions SET messaging_enabled = 0 WHERE id = ?').run(b.id);
    expect(service.send(a.id, { id: sendId, to: `W-${b.number}`, text: 'first' })).toEqual({ id: sendId, state: 'notified', wakes: true });
    expect(errorOf(() => service.send(a.id, { id: sendId, to: `W-${b.number}`, text: 'other' }))).toMatchObject({ status: 409, code: 'id_reused' });
    enable(b.id);
    db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = ?").run(b.id);
    expect(service.send(a.id, { id: sendId, to: `W-${b.number}`, text: 'first' })).toEqual({ id: sendId, state: 'notified', wakes: true });
    db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = ?").run(a.id);
    expect(service.send(a.id, { id: sendId, to: `W-${b.number}`, text: 'first' })).toEqual({ id: sendId, state: 'notified', wakes: true });
    expect(errorOf(() => service.send(a.id, { to: `W-${b.number}`, text: 'after archive' }))).toMatchObject({ status: 404, code: 'conversation_not_found' });

    db.prepare('UPDATE sessions SET archived_at = NULL WHERE id = ?').run(b.id);
    const c = makeSession(1, 'Gamma');
    enable(c.id, b.id);
    const replyId = randomUUID();
    const incoming = repo.insert({
      id: randomUUID(), threadId: randomUUID(), replyTo: null, fromNumber: b.number, toNumber: c.number,
      requestedToNumber: c.number, fromName: 'Beta', body: 'question', noticeId: randomUUID(), state: 'notified', reason: null,
    });
    expect(service.reply(c.id, incoming.id, { id: replyId, text: 'answer' })).toEqual({ id: replyId, state: 'pending', wakes: true });
    repo.markNotified(replyId, 'chat');
    db.prepare('UPDATE sessions SET messaging_enabled = 0 WHERE id = ?').run(b.id);
    expect(service.reply(c.id, incoming.id, { id: replyId, text: 'answer' })).toEqual({ id: replyId, state: 'notified', wakes: true });
    expect(errorOf(() => service.reply(c.id, incoming.id, { id: replyId, text: 'other' }))).toMatchObject({ status: 409, code: 'id_reused' });
  });
});

describe('read and reply', () => {
  it('returns the sender number and name, the fixed notice and the body apart; only the addressed chat can read it', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    const c = makeSession(1, 'Gamma');
    enable(a.id, b.id, c.id);
    const sent = service.send(a.id, { to: `W-${b.number}`, text: 'the body' });
    repo.setReason(sent.id, 'not_delivered_yet');
    const pending = service.read(b.id, sent.id);
    expect(pending).toMatchObject({
      id: sent.id, from: { number: `W-${a.number}`, name: 'Alpha' }, replyTo: null, notice: MESSAGE_NOTICE_TEXT, text: 'the body',
    });
    expect(pending.notice).toContain('not from your user');
    expect(repo.findById(sent.id)).toMatchObject({ state: 'read', reason: null, readAt: expect.any(String) });
    expect(errorOf(() => service.read(c.id, sent.id))).toMatchObject({ status: 404, code: 'message_not_found' });
    expect(errorOf(() => service.read(a.id, sent.id))).toMatchObject({ status: 404, code: 'message_not_found' });
    repo.markNotified(sent.id, 'chat');
    repo.markFailed(sent.id, 'late');
    expect(repo.findById(sent.id)).toMatchObject({ state: 'read', reason: null });
    service.read(b.id, sent.id);
    expect(repo.findById(sent.id)).toMatchObject({ state: 'read', readAt: expect.any(String) });
    expect(repo.pending()).toEqual([]);
  });

  it('reads a failed message as read and clears its reason', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    const sent = service.send(a.id, { to: `W-${b.number}`, text: 'late' });
    repo.markFailed(sent.id, 'delivery_unknown: claude exited');
    expect(repo.findById(sent.id)).toMatchObject({ state: 'failed', reason: 'delivery_unknown: claude exited' });
    expect(service.read(b.id, sent.id).text).toBe('late');
    expect(repo.findById(sent.id)).toMatchObject({ state: 'read', reason: null, readAt: expect.any(String) });
  });

  it('replies to the sender in the same exchange, and snapshots a name that is missing as its number', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2);
    enable(a.id, b.id);
    const first = service.send(a.id, { to: `W-${b.number}`, text: 'question' });
    const reply = service.reply(b.id, first.id, { text: 'answer' });
    expect(repo.findById(reply.id)).toMatchObject({
      fromNumber: b.number, toNumber: a.number, fromName: `W-${b.number}`, replyTo: first.id, threadId: first.id, body: 'answer', state: 'pending',
    });
    const back = service.reply(a.id, reply.id, { text: 'thanks' });
    expect(repo.findById(back.id)).toMatchObject({ replyTo: reply.id, threadId: first.id, fromNumber: a.number, toNumber: b.number });
    expect(errorOf(() => service.reply(a.id, first.id, { text: 'not mine' }))).toMatchObject({ status: 404, code: 'message_not_found' });
  });

  it('refuses a reply when the other chat turned messaging off', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    const sent = service.send(a.id, { to: `W-${b.number}`, text: 'hello' });
    db.prepare('UPDATE sessions SET messaging_enabled = 0 WHERE id = ?').run(a.id);
    expect(errorOf(() => service.reply(b.id, sent.id, { text: 'back' }))).toMatchObject({ status: 409, code: 'messaging_off' });
  });
});

describe('numbers, windows and the operator view', () => {
  it('resolves a CLI window to its chat with the chat number, and a terminal window by its id', () => {
    const chat = makeSession(1, 'Alpha');
    const other = makeSession(2, 'Beta');
    enable(chat.id, other.id);
    db.prepare("INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target) VALUES (50, 'project', 1, 'local', 'm:1')").run();
    db.prepare("INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target) VALUES (51, 'project', 1, 'local', 'm:2')").run();
    db.prepare('UPDATE sessions SET window_id = 51 WHERE id = ?').run(chat.id);
    expect(conversations.resolveNumber(51)).toMatchObject({ kind: 'session', id: chat.id, number: chat.number });
    expect(conversations.resolveNumber(50)).toMatchObject({ kind: 'window', id: 50, number: 50 });
    // A message to the CLI window number is addressed to the chat's canonical number.
    const viaWindowId = randomUUID();
    service.send(other.id, { id: viaWindowId, to: 'W-51', text: 'via window number' });
    expect(service.send(other.id, { id: viaWindowId, to: 'W-51', text: 'via window number' })).toEqual({ id: viaWindowId, state: 'pending', wakes: true });
    expect(repo.findById(viaWindowId)).toMatchObject({ toNumber: chat.number, requestedToNumber: 51 });
    expect(errorOf(() => service.send(other.id, { id: viaWindowId, to: 'W-51', text: 'different' }))).toMatchObject({ status: 409, code: 'id_reused' });
    const list = service.list('W-51');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ to: { number: `W-${chat.number}` }, text: 'via window number' });
    // The CLI window closes and its number no longer resolves: the same send is still answered with the earlier result.
    db.prepare('DELETE FROM windows WHERE id = 51').run();
    db.prepare('UPDATE sessions SET window_id = NULL WHERE id = ?').run(chat.id);
    expect(conversations.resolveNumber(51)).toBeNull();
    expect(service.send(other.id, { id: viaWindowId, to: 'W-51', text: 'via window number' })).toEqual({ id: viaWindowId, state: 'pending', wakes: true });
    expect(errorOf(() => service.send(other.id, { id: viaWindowId, to: 'W-51', text: 'different' }))).toMatchObject({ status: 409, code: 'id_reused' });
    // No Claude Code in it: starting it again would change nothing.
    expect(service.setEnabled('W-50', true)).toEqual({ number: 'W-50', enabled: true, restartNeeded: false });
    expect((db.prepare('SELECT messaging_enabled AS enabled FROM windows WHERE id = 50').get() as { enabled: number }).enabled).toBe(1);
  });

  it('needs a restart only when the setting turns from off to on for a terminal window or a chat opened in the CLI', () => {
    const chat = makeSession(1, 'Alpha');
    const headless = makeSession(1, 'Headless');
    enable(headless.id);
    makeWindow(95, { label: 'Term' });
    db.prepare('UPDATE windows SET messaging_enabled = 0 WHERE id = 95').run();
    makeWindow(96);
    db.prepare('UPDATE sessions SET window_id = 96 WHERE id = ?').run(chat.id);
    expect(service.setEnabled(`W-${chat.number}`, true)).toEqual({ number: formatNumber(chat.number), enabled: true, restartNeeded: true });
    expect(service.setEnabled(`W-${chat.number}`, true)).toEqual({ number: formatNumber(chat.number), enabled: true, restartNeeded: false });
    expect(service.setEnabled('W-95', true)).toEqual({ number: 'W-95', enabled: true, restartNeeded: true });
    expect(service.setEnabled('W-95', true)).toEqual({ number: 'W-95', enabled: true, restartNeeded: false });
    expect(service.setEnabled(`W-${headless.number}`, true)).toEqual({ number: formatNumber(headless.number), enabled: true, restartNeeded: false });
  });

  it('needs no restart for a Codex window: codex queue takes a notice while it runs', () => {
    const chat = makeSession(1, 'Alpha');
    enable(chat.id);
    makeWindow(97, { workerType: 'codex' });
    db.prepare('UPDATE windows SET messaging_enabled = 0 WHERE id = 97').run();
    expect(service.setEnabled('W-97', true)).toEqual({ number: 'W-97', enabled: true, restartNeeded: false });
    expect(conversations.resolveWindow(97)).toMatchObject({ wakePath: 'codex_queue' });
  });

  it('lists newest first and updates the setting, nudging only when it is turned on', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    const number = formatNumber(a.number);
    expect(service.setEnabled(number, true)).toEqual({ number, enabled: true, restartNeeded: false });
    expect(nudges).toBe(1);
    service.setEnabled(`W-${b.number}`, true);
    nudges = 0;
    const first = service.send(a.id, { to: `W-${b.number}`, text: 'one' });
    const second = service.send(b.id, { to: number, text: 'two' });
    expect(service.list(number).map((item) => item.id)).toEqual([second.id, first.id]);
    expect(service.list(number)[0]).toMatchObject({
      threadId: second.id, replyTo: null, from: { number: `W-${b.number}`, name: 'Beta' }, to: { number, name: 'Alpha' }, direction: 'in', text: 'two', state: 'pending', reason: null,
    });
    expect(service.setEnabled(`W-${b.number}`, false)).toEqual({ number: `W-${b.number}`, enabled: false, restartNeeded: false });
    expect(errorOf(() => service.setEnabled('W-9999', true))).toMatchObject({ status: 404, code: 'conversation_not_found' });
    expect(errorOf(() => service.setEnabled('bad', true))).toMatchObject({ status: 400, code: 'invalid_number' });
  });
});


function makeWindow(id: number, options: {
  serverName?: string; workerType?: string | null; enabled?: boolean; label?: string | null; projectId?: number; ownerType?: string;
} = {}): void {
  const projectId = options.projectId ?? 1;
  const taskId = options.ownerType === 'task'
    ? Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (?, 't')").run(projectId).lastInsertRowid)
    : null;
  db.prepare(`
    INSERT INTO windows (id, owner_type, project_id, task_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?)
  `).run(
    id, options.ownerType ?? 'project', taskId === null ? projectId : null, taskId, options.serverName ?? 'local', `m:${id}`, options.label ?? null,
    options.workerType === undefined ? 'claude' : options.workerType, options.enabled === false ? 0 : 1,
  );
}

function insertServer(name: string, type: 'local' | 'agent'): void {
  db.prepare('INSERT OR IGNORE INTO servers (name, type) VALUES (?, ?)').run(name, type);
}

describe('terminal windows as peers and senders', () => {
  it('lists deliverable terminal windows with kind terminal and activity null, excluding other harnesses, non-local and closed ones', () => {
    const a = makeSession(1, 'Alpha');
    enable(a.id);
    makeWindow(60, { label: 'Term' });
    makeWindow(61, { workerType: 'codex' });
    makeWindow(66, { workerType: 'generic' });
    makeWindow(67, { workerType: null });
    makeWindow(62, { enabled: false });
    insertServer('remote', 'agent');
    makeWindow(63, { serverName: 'remote' });
    makeWindow(64, { projectId: 2 });
    // On Windows no terminal window is deliverable.
    const windowsService = new MessageService({
      repo, conversations: new Conversations(db, 'win32'), nudge: () => {}, listSessions: () => [view(a.id)],
    });
    expect(service.peers(a.id)).toEqual([
      { number: 'W-60', kind: 'terminal', name: 'Term', project: 'p', activity: null, harness: 'claude', wakes: true },
      { number: 'W-61', kind: 'terminal', name: 'W-61', project: 'p', activity: null, harness: 'codex', wakes: true },
      { number: 'W-64', kind: 'terminal', name: 'W-64', project: 'q', activity: null, harness: 'claude', wakes: true },
      { number: 'W-66', kind: 'terminal', name: 'W-66', project: 'p', activity: null, harness: 'generic', wakes: false },
    ]);
    expect(windowsService.peers(a.id)).toEqual([]);
    // macOS has no /proc for the start-time check and no `codex queue` target, so no terminal window is deliverable either.
    const macService = new MessageService({
      repo, conversations: new Conversations(db, 'darwin'), nudge: () => {}, listSessions: () => [view(a.id)],
    });
    expect(macService.peers(a.id)).toEqual([]);
  });

  it('leaves task windows out of peers even when they are on', () => {
    const a = makeSession(1, 'Alpha');
    enable(a.id);
    makeWindow(65, { ownerType: 'task', label: 'Task window' });
    expect(service.peers(a.id)).toEqual([]);
  });

  it('lists a chat opened in the CLI once as a chat, not again as its window', () => {
    const a = makeSession(1, 'Alpha');
    const chat = makeSession(2, 'CLI chat');
    enable(a.id, chat.id);
    makeWindow(70, { enabled: false, label: 'Ignored' });
    db.prepare('UPDATE windows SET messaging_enabled = 1 WHERE id = 70').run();
    db.prepare('UPDATE sessions SET window_id = 70 WHERE id = ?').run(chat.id);
    activity.set(chat.id, 'idle');
    expect(service.peers(a.id)).toEqual([
      { number: formatNumber(chat.number), kind: 'chat', name: 'CLI chat', project: 'q', activity: 'idle', harness: 'claude', wakes: true },
    ]);
  });

  it('reports wakes false for a chat opened in the CLI where no terminal wake path exists, but true for a headless chat', () => {
    const a = makeSession(1, 'Alpha');
    const headless = makeSession(2, 'Headless');
    const cli = makeSession(2, 'CLI chat');
    enable(a.id, headless.id, cli.id);
    makeWindow(71, { enabled: false, label: 'CLI window' });
    db.prepare('UPDATE sessions SET window_id = 71 WHERE id = ?').run(cli.id);
    activity.set(headless.id, 'idle');
    activity.set(cli.id, 'idle');
    const macService = new MessageService({
      repo, conversations: new Conversations(db, 'darwin'), nudge: () => {}, listSessions: () => [view(a.id), view(headless.id), view(cli.id)],
    });
    expect(macService.peers(a.id)).toEqual([
      { number: formatNumber(headless.number), kind: 'chat', name: 'Headless', project: 'q', activity: 'idle', harness: 'claude', wakes: true },
      { number: formatNumber(cli.number), kind: 'chat', name: 'CLI chat', project: 'q', activity: 'idle', harness: 'claude', wakes: false },
    ]);
    expect(macService.send(a.id, { to: formatNumber(cli.number), text: 'hello' }).wakes).toBe(false);
    expect(macService.send(a.id, { to: formatNumber(headless.number), text: 'hello' }).wakes).toBe(true);
  });

  it('lets a terminal window send, read and reply through its number, and refuses messaging itself', () => {
    const b = makeSession(1, 'Beta');
    enable(b.id);
    activity.set(b.id, 'idle');
    makeWindow(80, { label: 'Term' });
    expect(service.peersByNumber('W-80')).toEqual([
      { number: formatNumber(b.number), kind: 'chat', name: 'Beta', project: 'p', activity: 'idle', harness: 'claude', wakes: true },
    ]);
    const sent = service.sendByNumber('W-80', { to: `W-${b.number}`, text: 'from terminal' });
    expect(sent).toMatchObject({ state: 'pending', fromNumber: 80, toNumber: b.number, textLength: 13, created: true, wakes: true });
    expect(repo.findById(sent.id)).toMatchObject({ fromNumber: 80, toNumber: b.number, fromName: 'Term' });
    // The same id returns the earlier result and writes nothing new.
    expect(service.sendByNumber('W-80', { id: sent.id, to: `W-${b.number}`, text: 'from terminal' })).toMatchObject({
      id: sent.id, state: 'pending', created: false, wakes: true,
    });
    // The receiving chat reads it, then replies to the window.
    const read = service.read(b.id, sent.id);
    expect(read).toMatchObject({ from: { number: 'W-80', name: 'Term' }, text: 'from terminal' });
    const back = service.replyByNumber(`W-${b.number}`, sent.id, { text: 'back' });
    expect(back).toMatchObject({ fromNumber: b.number, toNumber: 80, textLength: 4, created: true, wakes: true });
    expect(service.readByNumber('W-80', back.id)).toMatchObject({ from: { number: `W-${b.number}`, name: 'Beta' }, text: 'back' });
    expect(errorOf(() => service.sendByNumber('W-80', { to: 'W-80', text: 'self' }))).toMatchObject({ status: 400, code: 'to_self' });
  });

  it('treats a CLI chat sending to its own window number as to_self', () => {
    const chat = makeSession(1, 'Alpha');
    const other = makeSession(1, 'Beta');
    enable(chat.id, other.id);
    makeWindow(81);
    db.prepare('UPDATE sessions SET window_id = 81 WHERE id = ?').run(chat.id);
    expect(errorOf(() => service.sendByNumber(`W-${chat.number}`, { to: 'W-81', text: 'self' }))).toMatchObject({ status: 400, code: 'to_self' });
  });
});

describe('inbox and harnesses with no wake path', () => {
  it('lists unread messages newest first with id, sender and time only, and drops them once read', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    const first = service.send(a.id, { to: `W-${b.number}`, text: 'first secret body' });
    const second = service.send(a.id, { to: `W-${b.number}`, text: 'second secret body' });
    const items = service.inbox(`W-${b.number}`);
    expect(items).toEqual([
      { id: second.id, from: { number: `W-${a.number}`, name: 'Alpha' }, sentAt: expect.any(String) },
      { id: first.id, from: { number: `W-${a.number}`, name: 'Alpha' }, sentAt: expect.any(String) },
    ]);
    expect(JSON.stringify(items)).not.toContain('secret body');
    expect(Object.keys(items[0]).sort()).toEqual(['from', 'id', 'sentAt']);
    service.read(b.id, first.id);
    expect(service.inbox(`W-${b.number}`).map((item) => item.id)).toEqual([second.id]);
    // A failed but unread message is still listed and can be read.
    service.read(b.id, second.id);
    const failed = service.send(a.id, { to: `W-${b.number}`, text: 'failed body' });
    repo.markFailed(failed.id, 'delivery_unknown: claude exited');
    expect(service.inbox(`W-${b.number}`).map((item) => item.id)).toEqual([failed.id]);
  });

  it('returns the newest 50 unread and leaves the rest pending, not failed', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    const ids: string[] = [];
    for (let i = 0; i < 55; i++) ids.push(randomUUID());
    for (const [i, id] of ids.entries()) service.send(a.id, { id, to: `W-${b.number}`, text: `body ${i}` });
    const items = service.inbox(`W-${b.number}`);
    expect(items).toHaveLength(50);
    expect(items[0].id).toBe(ids[54]);
    expect(items[49].id).toBe(ids[5]);
    expect(repo.pending()).toHaveLength(55);
    expect(repo.pending().every((row) => row.state === 'pending')).toBe(true);
  });

  it('answers conversation_not_found for an unknown or archived inbox target', () => {
    const a = makeSession(1, 'Alpha');
    enable(a.id);
    db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = ?").run(a.id);
    expect(errorOf(() => service.inbox(`W-${a.number}`))).toMatchObject({ status: 404, code: 'conversation_not_found' });
    expect(errorOf(() => service.inbox('W-9999'))).toMatchObject({ status: 404, code: 'conversation_not_found' });
  });

  it('sends to a generic window, reports wakes false, and lets it read from its inbox and reply', () => {
    const a = makeSession(1, 'Alpha');
    enable(a.id);
    activity.set(a.id, 'idle');
    makeWindow(100, { workerType: 'generic', label: 'Generic' });
    expect(service.peers(a.id)).toEqual([
      { number: 'W-100', kind: 'terminal', name: 'Generic', project: 'p', activity: null, harness: 'generic', wakes: false },
    ]);
    const id = randomUUID();
    const sent = service.send(a.id, { id, to: 'W-100', text: 'read me from inbox' });
    expect(sent).toEqual({ id, state: 'pending', wakes: false });
    expect(service.send(a.id, { id, to: 'W-100', text: 'read me from inbox' })).toEqual({ id, state: 'pending', wakes: false });
    repo.setReason(id, 'no_wake_path');
    expect(repo.findById(id)).toMatchObject({ state: 'pending', reason: 'no_wake_path' });
    const inbox = service.inbox('W-100');
    expect(inbox).toEqual([{ id, from: { number: `W-${a.number}`, name: 'Alpha' }, sentAt: expect.any(String) }]);
    expect(JSON.stringify(inbox)).not.toContain('read me from inbox');
    expect(service.readByNumber('W-100', id)).toMatchObject({
      id, from: { number: `W-${a.number}`, name: 'Alpha' }, text: 'read me from inbox', notice: MESSAGE_NOTICE_TEXT,
    });
    expect(repo.findById(id)).toMatchObject({ state: 'read', reason: null });
    expect(service.inbox('W-100')).toEqual([]);
    const back = service.replyByNumber('W-100', id, { text: 'answer' });
    expect(back).toMatchObject({ state: 'pending', fromNumber: 100, toNumber: a.number, wakes: true, created: true });
    expect(service.read(a.id, back.id).text).toBe('answer');
  });

  it('reports wakes true for chats and windows with a wake path, and false when replying to a window with none', () => {
    const a = makeSession(1, 'Alpha');
    const b = makeSession(2, 'Beta');
    enable(a.id, b.id);
    makeWindow(101, { workerType: 'claude' });
    makeWindow(102, { workerType: 'codex' });
    makeWindow(103, { workerType: 'generic' });
    expect(service.send(a.id, { to: `W-${b.number}`, text: 'chat' }).wakes).toBe(true);
    expect(service.send(a.id, { to: 'W-101', text: 'claude' }).wakes).toBe(true);
    expect(service.send(a.id, { to: 'W-102', text: 'codex' }).wakes).toBe(true);
    const toGeneric = service.send(a.id, { to: 'W-103', text: 'generic' });
    expect(toGeneric.wakes).toBe(false);
    const incoming = repo.insert({
      id: randomUUID(), threadId: randomUUID(), replyTo: null, fromNumber: 103, toNumber: a.number,
      requestedToNumber: a.number, fromName: 'W-103', body: 'from generic', noticeId: randomUUID(), state: 'pending', reason: 'no_wake_path',
    });
    expect(service.reply(a.id, incoming.id, { text: 'reply to generic' }).wakes).toBe(false);
  });
});

describe('whoami', () => {
  it('names a terminal window and maps a CLI window to its chat', () => {
    const chat = makeSession(2, 'Chat in CLI');
    chat.id;
    const number = formatNumber(chat.number);
    enable(chat.id);
    makeWindow(90, { label: 'Term' });
    makeWindow(91);
    db.prepare('UPDATE sessions SET window_id = 91 WHERE id = ?').run(chat.id);
    expect(service.whoami(90)).toEqual({ number: 'W-90', kind: 'terminal', name: 'Term', project: 'p', enabled: true });
    expect(service.whoami(91)).toEqual({ number, kind: 'chat', name: 'Chat in CLI', project: 'q', enabled: true });
    expect(errorOf(() => service.whoami(9999))).toMatchObject({ status: 404, code: 'conversation_not_found' });
  });

  it('answers conversation_not_found for an archived chat', () => {
    const chat = makeSession(1, 'Gone');
    enable(chat.id);
    makeWindow(92);
    db.prepare('UPDATE sessions SET window_id = 92 WHERE id = ?').run(chat.id);
    db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = ?").run(chat.id);
    expect(errorOf(() => service.whoami(92))).toMatchObject({ status: 404, code: 'conversation_not_found' });
  });
});
