import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { Conversations } from './Conversations';
import { MessageService } from './MessageService';
import { SqliteMessageRepository } from './SqliteMessageRepository';

let db: SqliteDatabase;
let repo: SqliteMessageRepository;
let service: MessageService;
let sessionsRepo: SqliteSessionRepository;

const DAY_START = '2026-01-15T15:00:00.000Z';

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  repo = new SqliteMessageRepository(db);
  sessionsRepo = new SqliteSessionRepository(db);
  service = new MessageService({ repo, conversations: new Conversations(db, 'linux'), nudge: () => {}, listSessions: () => [] });
});

function chat(title: string | null, permissionMode: 'bypassPermissions' | 'default' = 'bypassPermissions') {
  const session = sessionsRepo.create({
    projectId: 1, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: randomUUID(), cwd: '/tmp', configDir: null,
    model: null, effort: null, permissionMode,
  });
  if (title !== null) sessionsRepo.update(session.id, { title, model: null, effort: null, permissionMode });
  return { id: session.id, number: session.number, w: `W-${session.number}` };
}

function terminal(id: number, workerType: string | null = 'codex', ownerType: 'project' | 'task' = 'project'): void {
  const taskId = ownerType === 'task'
    ? Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run().lastInsertRowid)
    : null;
  db.prepare(`
    INSERT INTO windows (id, owner_type, project_id, task_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
    VALUES (?, ?, ?, ?, 'local', ?, ?, 'agent', ?, 1)
  `).run(id, ownerType, taskId === null ? 1 : null, taskId, `m:${id}`, `Term ${id}`, workerType);
}

function message(from: number, to: number, createdAt: string, body = 'hi', fromName = `name ${from}`): string {
  const id = randomUUID();
  repo.insert({
    id, threadId: id, replyTo: null, fromNumber: from, toNumber: to, requestedToNumber: to, fromName, body,
    noticeId: randomUUID(), state: 'pending', reason: null,
  });
  db.prepare('UPDATE conversation_messages SET created_at = ? WHERE id = ?').run(createdAt, id);
  return id;
}

const archive = (id: number): void => { db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = ?").run(id); };

describe('overview', () => {
  it('is empty, not an error, for a conversation that has no messages and is off', () => {
    const me = chat('Me');
    expect(service.overview(me.w, DAY_START)).toEqual({
      number: me.w, available: true, enabled: false, wakes: true, harness: 'claude', asksPermission: false, countSince: 0, peers: [],
    });
  });

  it('counts per peer and since the start of the day, and puts the one written with last first', () => {
    const me = chat('Me', 'default');
    const a = chat('A');
    const b = chat('B');
    message(me.number, a.number, '2026-01-15 14:59:59');
    message(a.number, me.number, '2026-01-15 15:00:00');
    message(me.number, b.number, '2026-01-16 00:00:00');
    const last = message(me.number, a.number, '2026-01-16 00:00:00', 'one\r\ntwo\nthree');
    const view = service.overview(me.w, DAY_START);
    expect(view.asksPermission).toBe(true);
    expect(view.countSince).toBe(3);
    expect(view.peers.map((peer) => [peer.number, peer.count])).toEqual([[a.w, 3], [b.w, 1]]);
    expect(view.peers[0]).toMatchObject({
      name: 'A', harness: 'claude', exists: true,
      last: { id: last, direction: 'out', excerpt: 'one two three', state: 'pending', reason: null, createdAt: '2026-01-16 00:00:00' },
    });
  });

  it('does not count a message written before a start that falls within a second', () => {
    const me = chat('Me');
    message(me.number, 900, '2026-01-15 15:00:00');
    message(me.number, 900, '2026-01-15 15:00:01');
    for (const since of ['2026-01-15T15:00:00.500Z', '2026-01-15T15:00:00.000001Z', '2026-01-16T00:00:00.900+09:00']) {
      expect(service.overview(me.w, since).countSince, since).toBe(1);
    }
    expect(service.overview(me.w, '2026-01-16T00:00:00.000+09:00').countSince).toBe(2);
  });

  it('keeps the counts and the last message of a peer that is archived or gone', () => {
    const me = chat('Me');
    const archived = chat('Old');
    message(me.number, archived.number, '2026-01-16 00:00:00');
    message(900, me.number, '2026-01-16 00:00:01', 'from the gone one', 'Gone name');
    message(me.number, 901, '2026-01-16 00:00:02');
    archive(archived.id);
    expect(service.overview(me.w, DAY_START).peers).toMatchObject([
      { number: 'W-901', name: 'W-901', harness: null, exists: false, count: 1 },
      { number: 'W-900', name: 'Gone name', harness: null, exists: false, count: 1, last: { direction: 'in' } },
      { number: archived.w, name: 'Old', harness: 'claude', exists: false, count: 1 },
    ]);
  });

  it('can be read for an archived chat, which cannot turn messaging on', () => {
    const me = chat('Me');
    const other = chat('Other');
    message(other.number, me.number, '2026-01-16 00:00:00');
    archive(me.id);
    expect(service.overview(me.w, DAY_START)).toMatchObject({ available: false, peers: [{ number: other.w }] });
    expect(service.list(me.w)).toHaveLength(1);
    expect(() => service.setEnabled(me.w, true)).toThrow(expect.objectContaining({ code: 'conversation_not_found' }));
  });

  it('answers a CLI window number with its chat, also when it names the peer of a list', () => {
    const me = chat('Me');
    const other = chat('Other');
    terminal(51, 'claude');
    terminal(52, 'claude');
    db.prepare('UPDATE sessions SET window_id = 51 WHERE id = ?').run(other.id);
    message(me.number, other.number, '2026-01-16 00:00:00');
    db.prepare('UPDATE sessions SET window_id = 52 WHERE id = ?').run(me.id);
    expect(service.overview('W-52', DAY_START).number).toBe(me.w);
    expect(service.list('W-52', { with: 'W-51' })).toHaveLength(1);
  });

  it('describes a terminal window, and says when messaging is not available for it', () => {
    terminal(60);
    terminal(61, 'claude', 'task');
    terminal(62, null);
    expect(service.overview('W-60', DAY_START)).toMatchObject({ available: true, enabled: true, wakes: true, harness: 'codex', asksPermission: null });
    expect(service.overview('W-61', DAY_START)).toMatchObject({ available: false, wakes: false, harness: 'claude' });
    expect(service.overview('W-62', DAY_START)).toMatchObject({ available: false, harness: null });
  });

  it('cuts a long body to 120 characters without splitting a character', () => {
    const me = chat('Me');
    message(me.number, 900, '2026-01-16 00:00:00', '𠮷'.repeat(64_000));
    expect(service.overview(me.w, DAY_START).peers[0].last.excerpt).toBe('𠮷'.repeat(120));
  });

  it('answers conversation_not_found for a number that names nothing', () => {
    expect(() => service.overview('W-9999', DAY_START)).toThrow(expect.objectContaining({ status: 404, code: 'conversation_not_found' }));
  });
});

describe('list', () => {
  it('narrows to one peer or to named messages, never to another conversation\'s', () => {
    const me = chat('Me');
    const a = chat('A');
    const b = chat('B');
    const oldest = message(a.number, me.number, '2026-01-01 00:00:00', 'oldest', 'A then');
    for (let i = 0; i < 100; i += 1) message(me.number, b.number, '2026-01-02 00:00:00');
    const elsewhere = message(a.number, b.number, '2026-01-03 00:00:00');

    expect(service.list(me.w)).toHaveLength(100);
    expect(service.list(me.w).some((item) => item.id === oldest)).toBe(false);
    expect(service.list(me.w, { with: a.w })).toMatchObject([{ id: oldest, direction: 'in', from: { name: 'A then' }, to: { name: 'Me' } }]);
    expect(service.list(me.w, { ids: [oldest, elsewhere] }).map((item) => item.id)).toEqual([oldest]);
    expect(service.list(me.w, { with: b.w, ids: [oldest] })).toEqual([]);
    expect(repo.findById(oldest)).toMatchObject({ state: 'pending', readAt: null });
  });

  it('finds named messages whatever the case of the ids', () => {
    const me = chat('Me');
    const written = message(me.number, 900, '2026-01-01 00:00:00');
    expect(service.list(me.w, { ids: [written.toUpperCase()] }).map((item) => item.id)).toEqual([written]);
  });

  it('looks named messages up by the index of their id', () => {
    const prepare = vi.spyOn(db, 'prepare');
    repo.listForNumber(1, 100, { ids: [randomUUID()] });
    const sql = prepare.mock.calls[0]![0];
    prepare.mockRestore();
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all({ number: 1, limit: 100, ids: '[]' }) as { detail: string }[];
    expect(plan.map((step) => step.detail).join('\n')).toContain('USING INDEX sqlite_autoindex_conversation_messages_1 (id=?)');
  });

  it('stores an id written in upper case in lower case, and takes a retry of it as the same message', () => {
    const me = chat('Me');
    const to = chat('A');
    for (const each of [me, to]) service.setEnabled(each.w, true);
    const given = randomUUID().toUpperCase();
    const first = service.sendByNumber(me.w, { id: given, to: to.w, text: 'hi' });
    expect(first.id).toBe(given.toLowerCase());
    expect(service.sendByNumber(me.w, { id: given, to: to.w, text: 'hi' }).created).toBe(false);
    expect(service.list(me.w, { ids: [given] }).map((item) => item.id)).toEqual([first.id]);
  });

  it('names a receiver that is gone by the name it last wrote under, else by its number', () => {
    const me = chat('Me');
    message(900, me.number, '2026-01-01 00:00:00', 'x', 'Gone name');
    message(me.number, 900, '2026-01-02 00:00:00');
    message(me.number, 901, '2026-01-03 00:00:00');
    expect(service.list(me.w).map((item) => item.to.name)).toEqual(['W-901', 'Gone name', 'Me']);
  });
});

describe('a message that was unread in a terminal', () => {
  const unreadInTerminal = (from: number, to: number): string => {
    const id = message(from, to, '2026-01-16 00:00:00');
    repo.markNotified(id, 'terminal');
    repo.markUnreadInTerminal(id);
    return id;
  };

  it('is only said to be unread once its recipient is a chat with no terminal, and the ledger keeps why', () => {
    const me = chat('Me');
    const moved = chat('Moved');
    const id = unreadInTerminal(me.number, moved.number);
    expect(service.list(me.w)).toMatchObject([{ id, reason: 'unread_moved' }]);
    expect(service.overview(me.w, DAY_START).peers[0].last.reason).toBe('unread_moved');
    expect(service.overview(moved.w, DAY_START).peers[0].last.reason).toBe('unread_moved');
    expect(repo.findById(id)?.reason).toBe('unread_in_terminal');
  });

  it('keeps the reason while the recipient is in a terminal', () => {
    const me = chat('Me');
    terminal(60);
    unreadInTerminal(me.number, 60);
    expect(service.list(me.w)).toMatchObject([{ reason: 'unread_in_terminal' }]);
    expect(service.overview(me.w, DAY_START).peers[0].last.reason).toBe('unread_in_terminal');
  });
});
