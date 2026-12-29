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
import { ThreadGate } from './ThreadGate';
import { SqliteThreadViewRepository } from './SqliteThreadViewRepository';
import { ThreadViews } from './ThreadViews';
import threadRoutes from './routes';

let db: SqliteDatabase;
let app: FastifyInstance;
let threadRepo: SqliteThreadRepository;
let archive: ThreadArchiveService;
let notificationBus: NotificationBus;
let principal: Principal;
let createSession: ReturnType<typeof vi.fn>;
let absence: ReturnType<typeof vi.fn>;
let activityOf: (id: number) => 'idle';
let emitted: Array<{ type: string; payload: unknown }>;

const session = {
  id: 101, number: 101, taskId: 1, projectId: 1, serverName: 'local', harness: 'claude', harnessSessionId: 'harness-secret',
  cwd: '/repo', configDir: null, model: null, effort: null, permissionMode: 'bypassPermissions', owner: 'chat', generation: 0,
  windowId: null, cliSessionId: null, runnerInstance: 0, title: 'Conversation', problem: null,
  forkedFrom: null, createdAt: '2025-01-01 00:00:00', updatedAt: '2025-01-01 00:00:00', archivedAt: null,
  activity: 'idle', background: [], schedules: [], schedulesUnknown: false, applied: null, lastTurn: null, lastTurnId: null, lastTurnEndedAt: null,
};

beforeEach(async () => {
  db = openDatabase(':memory:');
  threadRepo = new SqliteThreadRepository(db);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one'), (2, 'two', 'two')").run();
  principal = OPERATOR_PRINCIPAL;
  createSession = vi.fn(async () => session);
  absence = vi.fn(() => null);
  activityOf = () => 'idle';
  notificationBus = new NotificationBus();
  emitted = [];
  notificationBus.on((event) => emitted.push(event));
  const gate = new ThreadGate(threadRepo, new KeyedMutex());
  archive = new ThreadArchiveService(threadRepo, {
    assertCloseable: vi.fn(), close: vi.fn(async () => undefined), reopen: vi.fn(),
  }, gate);
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = principal; });
  await app.register(threadRoutes, {
    threadArchiveService: archive,
    threadRepo,
    threadViews: new ThreadViews(new SqliteThreadViewRepository(db), (id) => activityOf(id)),
    sessionService: { create: createSession, absence, activityOf } as never,
    notificationBus,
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

function addSession(taskId: number, projectId: number, archivedAt: string | null = null): number {
  const result = db.prepare(`
    INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, archived_at)
    VALUES (?, ?, 'local', 'claude', ?, '/repo', 'bypassPermissions', (SELECT COALESCE(MAX(number), 0) + 1 FROM sessions), ?)
  `).run(taskId, projectId, `conversation-${taskId}-${Date.now()}`, archivedAt);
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
    expect((await app.inject({ method: 'GET', url: '/api/threads?projectId=none' })).json().total).toBe(0);
    expect((await app.inject({ method: 'GET', url: '/api/threads?projectId=none' })).json().total).toBe(0);
    const renamed = await app.inject({ method: 'PATCH', url: `/api/threads/${rootId}`, payload: { title: 'Renamed' } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().title).toBe('Renamed');
    const child = await app.inject({ method: 'POST', url: `/api/threads/${rootId}/subthreads`, payload: { title: 'Child' } });
    expect(child.statusCode).toBe(201);
    expect(child.json().parentId).toBe(rootId);
    expect((await app.inject({ method: 'POST', url: `/api/threads/${rootId}/archive` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/threads/${rootId}/unarchive` })).statusCode).toBe(200);
    expect(emitted.map((event) => event.type)).toContain('thread:updated');
    expect(emitted.length).toBeGreaterThanOrEqual(5);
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

  it('selects a main conversation and refuses archived or foreign sessions', async () => {
    const id = createThread();
    const first = addSession(id, 1);
    const foreign = addSession(createThread('Other'), 1);
    const archived = addSession(id, 1, '2025-01-01 00:00:00');
    const selected = await app.inject({ method: 'PATCH', url: `/api/threads/${id}`, payload: { mainSessionId: first } });
    expect(selected.statusCode).toBe(200);
    expect(selected.json().mainSessionId).toBe(first);
    expect((await app.inject({ method: 'PATCH', url: `/api/threads/${id}`, payload: { mainSessionId: foreign } })).json().code).toBe('session_not_in_thread');
    absence.mockReturnValueOnce('archived');
    expect((await app.inject({ method: 'PATCH', url: `/api/threads/${id}`, payload: { mainSessionId: archived } })).json().code).toBe('session_archived');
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
    expect((await app.inject({ method: 'PATCH', url: `/api/threads/${root}`, payload: { title: 'No edit' } })).json().code).toBe('thread_archived');
    expect((await app.inject({ method: 'POST', url: `/api/threads/${root}/conversations`, payload: { serverName: 'local' } })).json().code).toBe('thread_archived');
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
      expect((await app.inject({ method: 'GET', url: '/api/threads' })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url: '/api/threads', payload: { title: 'Blocked', projectId: 1 } })).statusCode).toBe(403);
    }
  });
});
