import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { ThreadConversations, type ConversationPlace } from './ThreadConversations';

let db: SqliteDatabase;
let threads: SqliteThreadRepository;
let sessions: SqliteSessionRepository;
let conversations: ThreadConversations;
let made = 0;

beforeEach(() => {
  db = openDatabase(':memory:');
  threads = new SqliteThreadRepository(db);
  sessions = new SqliteSessionRepository(db);
  conversations = new ThreadConversations(db);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one'), (2, 'two', 'two')").run();
});

afterEach(() => db.close());

function write(taskId: number | null, projectId = 1, step?: { title: string; writes: boolean }) {
  return sessions.create({
    taskId, projectId, serverName: 'local', harness: 'claude', harnessSessionId: `h${++made}`, cwd: '/work', configDir: null,
    model: null, effort: null, permissionMode: 'default', step,
  });
}

function add(place: Partial<ConversationPlace> = {}) {
  const full: ConversationPlace = { threadId: null, projectId: 1, forStep: false, ...place };
  return conversations.add(full, (threadId) => write(threadId, full.projectId, full.forStep ? { title: 'step', writes: true } : undefined));
}

const rows = (table: 'tasks' | 'sessions') => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();

function expectRefusal(fn: () => unknown, code: string): void {
  const before = [rows('tasks'), rows('sessions')];
  expect(fn).toThrowError(expect.objectContaining({ name: 'ThreadError', code }));
  expect([rows('tasks'), rows('sessions')]).toEqual(before);
}

describe('ThreadConversations.takeBack', () => {
  const remove = (id: number) => () => { sessions.remove(id); };

  it('leaves neither the conversation nor the thread made for it', () => {
    const session = add();
    conversations.takeBack(session.id, remove(session.id));
    expect([rows('tasks'), rows('sessions')]).toEqual([[], []]);
  });

  it('keeps a thread that has something else by then, and one made by the user', () => {
    const first = add();
    const second = add({ threadId: first.taskId });
    conversations.takeBack(first.id, remove(first.id));
    expect(threads.find(first.taskId!)).not.toBeNull();
    expect(sessions.find(second.id)).not.toBeNull();

    const own = threads.create({ title: 'mine', projectId: 1 });
    const inOwn = add({ threadId: own.id });
    conversations.takeBack(inOwn.id, remove(inOwn.id));
    expect(threads.find(own.id)).not.toBeNull();
  });

  it('takes nothing back when the row cannot be removed', () => {
    const session = add();
    expect(() => conversations.takeBack(session.id, () => { throw new Error('no'); })).toThrow('no');
    expect(threads.find(session.taskId!)).not.toBeNull();
  });
});

describe('ThreadConversations.add', () => {
  it('makes a thread for a conversation given none, as its main one', () => {
    const session = add();
    expect(threads.find(session.taskId!)).toMatchObject({ projectId: 1, origin: 'chat', mainSessionId: session.id, title: '' });
  });

  it('keeps the first conversation as the main one and follows its name only', () => {
    const first = add();
    const second = add({ threadId: first.taskId });
    sessions.nameIfUnnamed(second.id, 'second');
    sessions.nameIfUnnamed(first.id, 'from the message');
    sessions.nameByTitle(first.id, 'generated');
    expect(threads.find(first.taskId!)).toMatchObject({ mainSessionId: first.id, title: 'generated' });
    sessions.update(first.id, { title: 'mine', model: null, effort: null, permissionMode: 'default' });
    expect(threads.find(first.taskId!)!.title).toBe('mine');
  });

  it('stops following once the thread is renamed', () => {
    const session = add();
    threads.rename(session.taskId!, 'thread name');
    sessions.update(session.id, { title: 'chat name', model: null, effort: null, permissionMode: 'default' });
    expect(threads.find(session.taskId!)!.title).toBe('thread name');
  });

  it('takes the conversations of any project into a thread of none, without renaming it', () => {
    const thread = threads.create({ title: 'across', projectId: null });
    const one = add({ threadId: thread.id, projectId: 1 });
    add({ threadId: thread.id, projectId: 2 });
    sessions.nameIfUnnamed(one.id, 'one');
    expect(threads.find(thread.id)).toMatchObject({ origin: 'thread', mainSessionId: one.id, title: 'across' });
  });

  it('never makes a step conversation the main one', () => {
    const thread = threads.create({ title: 't', projectId: 1 });
    add({ threadId: thread.id, forStep: true });
    expect(threads.find(thread.id)!.mainSessionId).toBeNull();
    const chat = add({ threadId: thread.id });
    expect(threads.find(thread.id)!.mainSessionId).toBe(chat.id);
  });

  it('refuses another project, an archived thread and a missing one', () => {
    const thread = threads.create({ title: 't', projectId: 1 });
    expectRefusal(() => add({ threadId: thread.id, projectId: 2 }), 'project_mismatch');
    expectRefusal(() => add({ threadId: 999 }), 'thread_not_found');
    threads.markArchived(thread.id, false);
    expectRefusal(() => add({ threadId: thread.id }), 'thread_archived');
  });

  it('writes no thread when the conversation cannot be written', () => {
    expect(() => conversations.add({ threadId: null, projectId: 1, forStep: false }, () => { throw new Error('no room'); })).toThrow('no room');
    expect(rows('tasks')).toEqual([]);
  });
});

describe('ThreadConversations.adoptLoose', () => {
  function setTimes(id: number, archivedAt: string | null): void {
    db.prepare("UPDATE sessions SET created_at = '2026-01-01 00:00:00', updated_at = '2026-02-02 00:00:00', archived_at = ? WHERE id = ?").run(archivedAt, id);
  }

  it('gives every loose conversation a thread of its own, once', () => {
    const task = threads.create({ title: 'task', projectId: 1 });
    const attached = write(task.id);
    const loose = write(null);
    sessions.nameIfUnnamed(loose.id, 'loose');
    const archived = write(null, 2);
    setTimes(loose.id, null);
    setTimes(archived.id, '2026-03-03 00:00:00');
    const fork = write(null);
    db.prepare('UPDATE sessions SET forked_from_session_id = ? WHERE id = ?').run(loose.id, fork.id);
    const step = write(task.id, 1, { title: 'step', writes: true });
    const orphanStep = write(null, 1, { title: 'orphan', writes: true });
    const order = () => sessions.list({ archived: false }).map((s) => [s.id, s.updatedAt]);
    const before = order();

    expect(conversations.adoptLoose()).toBe(3);
    expect(conversations.adoptLoose()).toBe(0);

    expect(order()).toEqual(before);
    expect(sessions.find(attached.id)!.taskId).toBe(task.id);
    expect(sessions.find(step.id)!.taskId).toBe(task.id);
    expect(sessions.find(orphanStep.id)!.taskId).toBeNull();
    expect(new Set([loose, archived, fork].map((s) => sessions.find(s.id)!.taskId)).size).toBe(3);
    expect(threads.find(sessions.find(loose.id)!.taskId!)).toMatchObject({
      title: 'loose', origin: 'chat', projectId: 1, mainSessionId: loose.id, archivedAt: null,
      createdAt: '2026-01-01 00:00:00', updatedAt: '2026-02-02 00:00:00',
    });
    expect(threads.find(sessions.find(archived.id)!.taskId!)).toMatchObject({
      projectId: 2, mainSessionId: archived.id, archivedAt: '2026-03-03 00:00:00', updatedAt: '2026-02-02 00:00:00',
    });
    expect(db.prepare('SELECT id FROM sessions WHERE archived_with_thread = 1').pluck().all()).toEqual([archived.id]);
    // The task that was there before gets a main conversation and keeps its title.
    expect(threads.find(task.id)).toMatchObject({ title: 'task', mainSessionId: attached.id });
  });

  it('picks the oldest conversation that is not archived, else the oldest, and none among steps', () => {
    const mixed = threads.create({ title: 'mixed', projectId: 1 });
    const old = write(mixed.id);
    const open = write(mixed.id);
    setTimes(old.id, '2026-03-03 00:00:00');
    const closed = threads.create({ title: 'closed', projectId: 1 });
    const first = write(closed.id);
    const second = write(closed.id);
    setTimes(first.id, '2026-03-03 00:00:00');
    setTimes(second.id, '2026-03-03 00:00:00');
    const stepsOnly = threads.create({ title: 'steps', projectId: 1 });
    write(stepsOnly.id, 1, { title: 'step', writes: true });

    conversations.adoptLoose();

    expect(threads.find(mixed.id)!.mainSessionId).toBe(open.id);
    expect(threads.find(closed.id)!.mainSessionId).toBe(first.id);
    expect(threads.find(stepsOnly.id)!.mainSessionId).toBeNull();
  });

  it('writes nothing when it fails part way', () => {
    write(null);
    const second = write(null);
    db.exec(`CREATE TRIGGER fail_second BEFORE UPDATE OF task_id ON sessions WHEN OLD.id = ${second.id} BEGIN SELECT RAISE(ABORT, 'stopped'); END`);

    expect(() => conversations.adoptLoose()).toThrow('stopped');

    expect(rows('tasks')).toEqual([]);
    expect(sessions.list({ archived: false }).map((s) => s.taskId)).toEqual([null, null]);
  });
});

describe('ThreadConversations.archiveOne', () => {
  const archive = (id: number) => conversations.archiveOne(id, () => sessions.archive(id));
  const addTo = (threadId: number) => add({ threadId });
  const sessionRow = (id: number) => db.prepare('SELECT archived_at, archived_with_thread FROM sessions WHERE id = ?').get(id);
  const run = (threadId: number) => db.prepare("INSERT INTO runs (task_id, number, status) VALUES (?, 1, 'open')").run(threadId);

  it('archives a chat\'s thread with its last conversation', () => {
    const only = add();
    expect(archive(only.id)).toBe(only.taskId);
    expect(threads.find(only.taskId!)!.archivedAt).not.toBeNull();
    expect(sessionRow(only.id)).toMatchObject({ archived_at: expect.any(String), archived_with_thread: 1 });
  });

  it('opens the conversation that moved last first when the main one is archived', () => {
    const first = add();
    const older = addTo(first.taskId!);
    const newer = addTo(first.taskId!);
    db.prepare("UPDATE sessions SET updated_at = datetime('now', '-1 day') WHERE id = ?").run(older.id);
    expect(archive(first.id)).toBe(first.taskId);
    expect(threads.find(first.taskId!)).toMatchObject({ archivedAt: null, mainSessionId: newer.id });
    expect(sessionRow(first.id)).toMatchObject({ archived_with_thread: 0 });
    expect(archive(older.id)).toBeNull();
  });

  it.each([
    ['has a run', (threadId: number) => { run(threadId); }],
    ['has an active subthread', (threadId: number) => { threads.create({ title: 'sub', projectId: 1, parentId: threadId }); }],
    ['was made as a thread', (threadId: number) => { db.prepare("UPDATE tasks SET thread_origin = 'thread' WHERE id = ?").run(threadId); }],
    ['is a task made as before', (threadId: number) => { db.prepare('UPDATE tasks SET thread_origin = NULL WHERE id = ?').run(threadId); }],
  ])('leaves a thread that %s', (_name, prepare) => {
    const only = add();
    prepare(only.taskId!);
    archive(only.id);
    expect(threads.find(only.taskId!)!.archivedAt).toBeNull();
  });

  // It takes no thread lock: a run may be made for a thread that has just been archived with its last conversation.
  it('loses neither the conversation nor the run when a run is made right after', () => {
    const only = add();
    archive(only.id);
    const tasks = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));

    const made = tasks.prepareRun(only.taskId!);
    tasks.updateStatus(made, 'open');

    expect(threads.find(only.taskId!)!.archivedAt).toBeNull();
    expect(sessionRow(only.id)).toMatchObject({ archived_at: null, archived_with_thread: 0 });
    expect(db.prepare('SELECT COUNT(*) FROM runs WHERE task_id = ?').pluck().get(only.taskId!)).toBe(1);
  });
});
