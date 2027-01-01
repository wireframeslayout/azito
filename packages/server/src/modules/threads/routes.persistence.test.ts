import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { KeyedMutex } from '../../shared/keyedMutex';
import { NotificationBus } from '../notifications/NotificationBus';
import { SessionError } from '../sessions/Session';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { ThreadArchiveService } from './ThreadArchiveService';
import { ThreadError } from './Thread';
import { ThreadGate } from './ThreadGate';
import { SqliteThreadViewRepository } from './SqliteThreadViewRepository';
import { ThreadViews } from './ThreadViews';
import threadRoutes from './routes';
import { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';
import { NO_CONVERSATIONS } from '../tasks/testing/noConversations';

let db: SqliteDatabase;
let app: FastifyInstance;
let threadRepo: SqliteThreadRepository;
let archive: ThreadArchiveService;
let notificationBus: NotificationBus;
let principal: Principal;
let createSession: ReturnType<typeof vi.fn>;
let absence: ReturnType<typeof vi.fn>;
let emitted: Array<{ type: string; payload: unknown }>;
let nextSession = 1;

const session = {
  messagingEnabled: false,
  id: 101, number: 101, taskId: 1, projectId: 1, serverName: 'local', harness: 'claude', hasTerminal: true, harnessSessionId: 'harness-secret',
  cwd: '/repo', configDir: null, model: null, effort: null, permissionMode: 'bypassPermissions', owner: 'chat', generation: 0,
  windowId: null, cliSessionId: null, runnerInstance: 0, title: 'Conversation', problem: null,
  forkedFrom: null, createdAt: '2025-01-01 00:00:00', updatedAt: '2025-01-01 00:00:00', archivedAt: null,
  activity: 'idle', formerNumbers: [], leftWindows: [], background: [], schedules: [], schedulesUnknown: false, applied: null, lastTurn: null, lastTurnId: null, lastTurnEndedAt: null,
};

beforeEach(async () => {
  db = openDatabase(':memory:');
  threadRepo = new SqliteThreadRepository(db);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one'), (2, 'two', 'two')").run();
  principal = OPERATOR_PRINCIPAL;
  createSession = vi.fn(async () => session);
  absence = vi.fn(() => null);
  nextSession = 1;
  notificationBus = new NotificationBus();
  emitted = [];
  notificationBus.on((event) => emitted.push(event));
  const gate = new ThreadGate(threadRepo, new KeyedMutex());
  archive = new ThreadArchiveService(threadRepo, {
    holdsBatch: () => false,
    assertCloseable: vi.fn(), stopSteps: vi.fn(async () => []), close: vi.fn(async () => undefined), reopen: vi.fn(),
  }, {
    ...NO_CONVERSATIONS,
    // As the real one: none of the thread's conversations is open when it returns.
    close: async (threadId) => { db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE task_id = ? AND archived_at IS NULL").run(threadId); },
  }, gate);
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = principal; });
  await app.register(threadRoutes, {
    threadArchiveService: archive,
    threadRepo,
    threadViews: new ThreadViews(new SqliteThreadViewRepository(db), (ids) => new Map(ids.map((id) => [id, 'idle' as const]))),
    sessionService: { create: createSession, absence } as never,
    notificationBus,
    referenceRepo: new SqliteThreadReferenceRepository(db),
    projectRepo: { findById: () => null },
  });
});

afterEach(async () => {
  notificationBus.destroy();
  await app.close();
  db.close();
});

function createThread(title = 'Thread', projectId: number | null = 1): number {
  return threadRepo.create({ title, projectId }).id;
}

function addSession(taskId: number, projectId: number, archivedAt: string | null = null, forStep = false): number {
  const result = db.prepare(`
    INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, archived_at, for_step)
    VALUES (?, ?, 'local', 'claude', ?, '/repo', 'bypassPermissions', (SELECT COALESCE(MAX(number), 0) + 1 FROM sessions), ?, ?)
  `).run(taskId, projectId, `conversation-${taskId}-${nextSession++}`, archivedAt, forStep ? 1 : 0);
  return Number(result.lastInsertRowid);
}

describe('/api/threads', () => {
  it('lists, creates, details, renames, creates subthreads, archives and restores with notifications', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/threads', payload: { title: '  Root  ', projectId: 1 } });
    expect(created.statusCode).toBe(201);
    expect(created.json().title).toBe('Root');
    const rootId = created.json().id as number;

    expect((await app.inject({ method: 'GET', url: '/api/threads?projectId=1' })).json()).toMatchObject({ total: 1 });
    expect((await app.inject({ method: 'GET', url: `/api/threads/${rootId}` })).json()).toMatchObject({ id: rootId, parent: null, subthreads: [] });
    expect((await app.inject({ method: 'GET', url: '/api/threads?projectId=none' })).json().threads.map((thread: { id: number }) => thread.id)).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/threads?parentId=none' })).json().threads.map((thread: { id: number }) => thread.id)).toEqual([rootId]);
    const renamed = await app.inject({ method: 'PATCH', url: `/api/threads/${rootId}`, payload: { title: 'Renamed' } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().title).toBe('Renamed');
    const child = await app.inject({ method: 'POST', url: `/api/threads/${rootId}/subthreads`, payload: { title: 'Child' } });
    expect(child.statusCode).toBe(201);
    expect(child.json().parentId).toBe(rootId);
    expect((await app.inject({ method: 'POST', url: `/api/threads/${rootId}/archive` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/threads/${rootId}/unarchive` })).statusCode).toBe(200);
    expect(emitted.map((event) => (event.payload as { threadId: number }).threadId)).toEqual([rootId, rootId, rootId, child.json().id, rootId, child.json().id, rootId, child.json().id]);
  });

  it('adds a conversation through SessionService.create and does not start a turn', async () => {
    const id = createThread();
    const response = await app.inject({
      method: 'POST', url: `/api/threads/${id}/conversations`,
      payload: { serverName: 'local' },
    });
    expect(response.statusCode).toBe(201);
    expect(createSession).toHaveBeenCalledWith({
      projectId: 1, serverName: 'local', cwd: null, taskId: id, model: null, effort: null, permissionMode: 'bypassPermissions',
    });
    expect(response.json().harnessSessionId).toBe('harness-secret');
    expect(emitted).toContainEqual({ type: 'thread:updated', payload: { threadId: id } });
    expect((await app.inject({
      method: 'POST', url: `/api/threads/${id}/conversations`, payload: { serverName: 'local', taskId: id },
    })).json().code).toBe('invalid_request');
  });

  it('edits archived threads and refuses archived, step or foreign main conversations', async () => {
    const id = createThread();
    const first = addSession(id, 1);
    const foreign = addSession(createThread('Other'), 1);
    const archived = addSession(id, 1, '2025-01-01 00:00:00');
    const step = addSession(id, 1, null, true);
    const selected = await app.inject({ method: 'PATCH', url: `/api/threads/${id}`, payload: { mainSessionId: first } });
    expect(selected.statusCode).toBe(200);
    expect(selected.json().mainSessionId).toBe(first);
    expect((await app.inject({ method: 'PATCH', url: `/api/threads/${id}`, payload: { mainSessionId: foreign } })).json().code).toBe('session_not_in_thread');
    absence.mockReturnValueOnce('archived');
    expect((await app.inject({ method: 'PATCH', url: `/api/threads/${id}`, payload: { mainSessionId: archived } })).json().code).toBe('session_archived');
    expect((await app.inject({ method: 'PATCH', url: `/api/threads/${id}`, payload: { mainSessionId: step } })).json().code).toBe('step_session_not_openable');
    await app.inject({ method: 'POST', url: `/api/threads/${id}/archive` });
    const renamed = await app.inject({ method: 'PATCH', url: `/api/threads/${id}`, payload: { title: 'Archived edit' } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().title).toBe('Archived edit');
  });

  it('answers thread errors with the specified status and code', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/threads/999' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/threads', payload: { title: 'Missing project', projectId: 99 } })).json().code).toBe('project_not_found');
    const cross = createThread('Cross', null);
    expect((await app.inject({ method: 'POST', url: `/api/threads/${cross}/subthreads`, payload: { title: 'No project' } })).json().code).toBe('project_required');
    const root = createThread('Root');
    const child = threadRepo.create({ title: 'Child', projectId: 1, parentId: root });
    expect((await app.inject({ method: 'POST', url: `/api/threads/${child.id}/subthreads`, payload: { title: 'Too deep' } })).json().code).toBe('too_deep');
    await app.inject({ method: 'POST', url: `/api/threads/${root}/archive` });
    expect((await app.inject({ method: 'POST', url: `/api/threads/${root}/subthreads`, payload: { title: 'Archived parent' } })).json().code).toBe('parent_archived');
    expect((await app.inject({ method: 'PATCH', url: `/api/threads/${root}`, payload: { title: 'Edited while archived' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/threads/${root}/conversations`, payload: { serverName: 'local' } })).json().code).toBe('thread_archived');
  });

  it('exposes an ordinary task as a thread and allows subthreads and conversations', async () => {
    const id = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 'Ordinary task')").run().lastInsertRowid);
    expect((await app.inject({ method: 'GET', url: '/api/threads' })).json().threads.map((thread: { id: number }) => thread.id)).toContain(id);
    expect((await app.inject({ method: 'GET', url: `/api/threads/${id}` })).json()).toMatchObject({ id, title: 'Ordinary task' });

    const child = await app.inject({ method: 'POST', url: `/api/threads/${id}/subthreads`, payload: { title: 'Child' } });
    expect(child.statusCode).toBe(201);
    expect(child.json()).toMatchObject({ parentId: id, title: 'Child' });

    createSession.mockResolvedValueOnce({ ...session, taskId: id });
    const conversation = await app.inject({ method: 'POST', url: `/api/threads/${id}/conversations`, payload: { serverName: 'local', requestId: '0f8fad5b-d9cb-469f-a165-70867728950e' } });
    expect(conversation.statusCode).toBe(201);
    expect(createSession).toHaveBeenLastCalledWith({
      projectId: 1, serverName: 'local', cwd: null, taskId: id, model: null, effort: null, permissionMode: 'bypassPermissions',
      requestId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    });
  });

  it('announces an ordinary task and its child when they are archived and restored', async () => {
    const add = db.prepare("INSERT INTO tasks (project_id, title, parent_id) VALUES (1, 'Ordinary task', ?)");
    const root = Number(add.run(null).lastInsertRowid);
    const child = Number(add.run(root).lastInsertRowid);
    for (const action of ['archive', 'unarchive']) {
      emitted.length = 0;
      expect((await app.inject({ method: 'POST', url: `/api/threads/${root}/${action}` })).statusCode).toBe(200);
      expect(emitted.map((event) => (event.payload as { threadId: number }).threadId).sort()).toEqual([root, child]);
    }
  });

  it('announces a child whose archive state changed before a later archive failure', async () => {
    const root = createThread('Root');
    const child = threadRepo.create({ title: 'Child', projectId: 1, parentId: root });
    vi.spyOn(archive, 'archive').mockImplementationOnce(async () => {
      threadRepo.markArchived(child.id, true);
      throw new ThreadError('approval_conflict', 'later child failed');
    });
    const response = await app.inject({ method: 'POST', url: `/api/threads/${root}/archive` });
    expect(response.statusCode).toBe(409);
    expect(emitted.map((event) => (event.payload as { threadId: number }).threadId)).toEqual([child.id]);
  });

  it('maps SessionError and ResourceExhaustedError like session routes', async () => {
    createSession.mockRejectedValueOnce(new SessionError(409, 'trust_required', 'Trust the folder', { path: '/repo' }));
    const response = await app.inject({ method: 'POST', url: `/api/threads/${createThread()}/conversations`, payload: { serverName: 'local' } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'Trust the folder', code: 'trust_required', path: '/repo' });

    createSession.mockRejectedValueOnce(new ResourceExhaustedError('local', {
      ok: false, reasons: ['memory'], memAvailablePercent: 1, loadPerCore: null, memAvailablePercentMin: 10,
      loadPerCoreMax: 2, skipped: null,
    }));
    const exhausted = await app.inject({ method: 'POST', url: `/api/threads/${createThread()}/conversations`, payload: { serverName: 'local' } });
    expect(exhausted.statusCode).toBe(409);
    expect(exhausted.json()).toMatchObject({ error: 'insufficient_resources', resources: { reasons: ['memory'] } });
  });

  it('rejects read-only clients, task keys and conversation keys on reads and writes', async () => {
    for (const denied of [
      { class: 'client', id: 8, scope: 'read' } as Principal,
      { class: 'task', id: 1 } as Principal,
      { class: 'session', id: 1 } as Principal,
    ]) {
      principal = denied;
      for (const request of ([
        { method: 'GET', url: '/api/threads' }, { method: 'GET', url: '/api/threads/1' },
        { method: 'POST', url: '/api/threads', payload: { title: 'Blocked', projectId: 1 } },
        { method: 'PATCH', url: '/api/threads/1', payload: { title: 'Blocked' } },
        { method: 'POST', url: '/api/threads/1/archive' }, { method: 'POST', url: '/api/threads/1/unarchive' },
        { method: 'POST', url: '/api/threads/1/subthreads', payload: { title: 'Blocked' } },
        { method: 'POST', url: '/api/threads/1/conversations', payload: { serverName: 'local' } },
      ] as const)) expect((await app.inject(request)).statusCode).toBe(403);
    }
  });
});
