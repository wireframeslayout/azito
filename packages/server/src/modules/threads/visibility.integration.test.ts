import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { createFixture, startHarness } from '../sessions/testing/sessionHarness';
import { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { NotificationBus } from '../notifications/NotificationBus';
import { KeyedMutex } from '../../shared/keyedMutex';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { SqliteThreadViewRepository } from './SqliteThreadViewRepository';
import { ThreadArchiveService } from './ThreadArchiveService';
import { ThreadGate } from './ThreadGate';
import { ThreadViews } from './ThreadViews';
import threadRoutes from './routes';
import { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';
import tasksRoutes from '../tasks/routes';
import { NO_CONVERSATIONS } from '../tasks/testing/noConversations';

describe('thread visibility and batched activity', () => {
  it('shows named and automatically created chats in threads but not task lists for either client scope', async () => {
    const fixture = createFixture();
    const harness = await startHarness(fixture);
    const db = harness.db;
    const threads = new SqliteThreadRepository(db);
    const taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
    const windowRepo = new SqliteWindowRepository(db);
    const thread = threads.create({ title: 'Chat thread', projectId: 1 });
    await harness.sessions.service.trust(1, 'local', fixture.project);
    const conversationIds: number[] = [];
    for (let i = 0; i < 8; i++) {
      conversationIds.push((await harness.sessions.service.create({ projectId: 1, serverName: 'local', cwd: null, taskId: thread.id, model: null, effort: null, permissionMode: 'bypassPermissions' })).id);
    }
    const automaticallyThreaded = await harness.sessions.service.create({ projectId: 1, serverName: 'local', cwd: null, taskId: null, model: null, effort: null, permissionMode: 'bypassPermissions' });
    const threadIds = [thread.id, automaticallyThreaded.taskId!];

    const prepare = vi.spyOn(db, 'prepare');
    const views = new ThreadViews(new SqliteThreadViewRepository(db), (ids) => harness.sessions.service.activitiesOf(ids));
    expect(views.list({ archived: false, limit: 200, offset: 0 }).threads.find(({ id }) => id === thread.id)?.conversations.open).toBe(8);
    expect(prepare).toHaveBeenCalledTimes(5); // count, page, conversations, turn activity, request activity
    prepare.mockRestore();

    let principal: Principal = OPERATOR_PRINCIPAL;
    const app = Fastify();
    const notifications = new NotificationBus();
    const gate = new ThreadGate(threads, new KeyedMutex());
    await app.register(threadRoutes, {
      threadArchiveService: new ThreadArchiveService(threads, { holdsBatch: () => false, assertCloseable() {}, async stopSteps() { return []; }, async close() {}, reopen() {} }, NO_CONVERSATIONS, gate),
      threadRepo: threads,
      threadViews: views,
      sessionService: harness.sessions.service,
      notificationBus: notifications,
      referenceRepo: new SqliteThreadReferenceRepository(db),
      projectRepo: { findById: () => null },
    });
    await app.register(tasksRoutes, {
      taskRepo, windowRepo,
    } as never);
    app.addHook('onRequest', async (request) => { request.principal = principal; });
    try {
      expect((await app.inject({ method: 'GET', url: '/api/threads' })).json().threads.map((item: { id: number }) => item.id)).toEqual(expect.arrayContaining(threadIds));
      const operatorTaskIds = (await app.inject({ method: 'GET', url: '/api/tasks' })).json().map((item: { id: number }) => item.id);
      for (const id of threadIds) expect(operatorTaskIds).not.toContain(id);
      principal = { class: 'client', id: 2, scope: 'read' };
      const readTaskIds = (await app.inject({ method: 'GET', url: '/api/tasks' })).json().map((item: { id: number }) => item.id);
      for (const id of threadIds) expect(readTaskIds).not.toContain(id);
    } finally {
      notifications.destroy();
      await app.close();
      harness.close();
    }
    expect(conversationIds).toHaveLength(8);
  });
});
