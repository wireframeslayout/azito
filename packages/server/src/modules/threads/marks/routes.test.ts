import Fastify from 'fastify';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, type SqliteDatabase } from '../../../shared/db/Database';
import type { Principal } from '../../../shared/auth/Principal';
import { NotificationBus } from '../../notifications/NotificationBus';
import { SqliteSessionRepository } from '../../sessions/SqliteSessionRepository';
import { ConversationThreadTools, type ConversationThreadToolsDeps } from '../ConversationThreadTools';
import { SqliteThreadRepository } from '../SqliteThreadRepository';
import { SqliteThreadMarkRepository } from './SqliteThreadMarkRepository';
import routes from './routes';

const opened: Array<{ db: Database.Database; app: ReturnType<typeof Fastify> }> = [];

const PRINCIPALS: Record<string, Principal> = {
  reader: { class: 'client', id: 2, scope: 'read' },
  task: { class: 'task', taskId: 1 } as Principal,
};

function setup() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  const threads = new SqliteThreadRepository(db as SqliteDatabase);
  const threadId = threads.create({ title: 'Thread', projectId: 1 }).id;
  const sessionId = Number(db
    .prepare("INSERT INTO sessions (number, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (1, ?, 1, 'local', 'claude', 'h', '/w', 'default')")
    .run(threadId).lastInsertRowid);
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.principal = PRINCIPALS[String(request.headers['x-principal'])] ?? { class: 'operator' };
  });
  void app.register(routes, { threadRepo: threads, markRepo: new SqliteThreadMarkRepository(db as SqliteDatabase) });
  const sessions = new SqliteSessionRepository(db as SqliteDatabase);
  // `createSubthread` asks nothing of the rest.
  const deps = {
    findSession: (id: number) => sessions.find(id),
    threads,
    archive: { underParent: async <T>(_id: number, work: () => T) => work() },
    notificationBus: new NotificationBus(),
  };
  const tools = new ConversationThreadTools(deps as unknown as ConversationThreadToolsDeps);
  opened.push({ db, app });
  const read = async () => (await app.inject({ method: 'GET', url: `/api/threads/${threadId}/marks` })).json();
  return { db, app, threads, threadId, sessionId, tools, read, caller: { sessionId, isCurrent: () => true } };
}

afterEach(async () => {
  for (const { db, app } of opened.splice(0)) {
    await app.close();
    db.close();
  }
});

const insertAction = (db: Database.Database, threadId: number, sessionId: number | null, requestId: string) => Number(db
  .prepare("INSERT INTO actions (request_id, thread_id, session_id, kind, title, detail, options, evidence, irreversible, created_at) VALUES (?, ?, ?, 'todo', 'secret title', '', '[]', '[]', 0, '2027-01-02 03:04:05')")
  .run(requestId, threadId, sessionId).lastInsertRowid);

describe('thread marks route', () => {
  it('lists what a conversation made, without titles of actions and without what no conversation made', async () => {
    const { db, app, threads, threadId, sessionId, tools, read, caller } = setup();
    await app.ready();
    const actionId = insertAction(db, threadId, sessionId, 'a');
    insertAction(db, threadId, null, 'b');
    threads.create({ title: 'from a screen', projectId: 1, parentId: threadId });
    const made = await tools.createSubthread(caller, 'by the conversation');

    const marks = await read();
    expect(marks.actions).toEqual([{ id: actionId, sessionId, kind: 'todo', state: 'open', at: '2027-01-02T03:04:05.000Z' }]);
    expect(marks.subthreads).toEqual([
      { threadId: Number(made.thread.slice(1)), sessionId, title: 'by the conversation', archived: false, at: expect.any(String) },
    ]);
  });

  it('does not name a conversation for a sub-thread that was there before it was asked for', async () => {
    const { app, threads, threadId, tools, read, caller } = setup();
    await app.ready();
    threads.create({ title: 'same', projectId: 1, parentId: threadId });
    expect(await tools.createSubthread(caller, 'same')).toMatchObject({ created: false });
    expect((await read()).subthreads).toEqual([]);
  });

  it('allows only the operator and reports a missing thread', async () => {
    const { app, threadId } = setup();
    await app.ready();
    for (const principal of ['reader', 'task']) {
      expect((await app.inject({ method: 'GET', url: `/api/threads/${threadId}/marks`, headers: { 'x-principal': principal } })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'GET', url: '/api/threads/999/marks' })).statusCode).toBe(404);
  });
});
