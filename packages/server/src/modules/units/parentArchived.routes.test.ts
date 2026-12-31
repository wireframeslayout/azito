import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { KeyedMutex } from '../../shared/keyedMutex';
import { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ThreadArchiveService, type ThreadRunCloser } from '../threads/ThreadArchiveService';
import { ThreadGate } from '../threads/ThreadGate';
import unitsRoutes, { type UnitsRouteOptions } from './routes';
import { NO_CONVERSATIONS } from '../tasks/testing/noConversations';

let db: SqliteDatabase;
let taskRepo: SqliteTaskRepository;
let threadRepo: SqliteThreadRepository;
let threadArchiveService: ThreadArchiveService;
let gate: ThreadGate;
let execute: ReturnType<typeof vi.fn>;
let followUp: ReturnType<typeof vi.fn>;
let executeStarted: ReturnType<typeof vi.fn<() => void>>;
let followUpStarted: ReturnType<typeof vi.fn<() => void>>;

function makeOptions(): UnitsRouteOptions {
  const unit = { id: 1, unitType: 'devops', phaseConfig: null };
  executeStarted = vi.fn<() => void>();
  followUpStarted = vi.fn<() => void>();
  execute = vi.fn(async (_unitId: number, taskId: number) => gate.withActive(taskId, () => { executeStarted(); }));
  followUp = vi.fn(async (_unitId: number, taskId: number) => gate.withActive(taskId, () => { followUpStarted(); }));
  return {
    unitRepo: {
      findAll: () => [],
      findById: (id: number) => (id === 1 ? unit : null),
    } as unknown as UnitsRouteOptions['unitRepo'],
    taskRepo,
    logRepo: { append: vi.fn(), findByTask: () => [], findByRun: () => [], findByUnit: () => [] } as unknown as UnitsRouteOptions['logRepo'],
    executeTaskUseCase: { execute, followUp } as unknown as UnitsRouteOptions['executeTaskUseCase'],
    projectRepo: { findById: () => ({ id: 1, defaultUnitId: null }) } as unknown as UnitsRouteOptions['projectRepo'],
    projectServerRepo: { find: () => null, findByProject: () => [] } as unknown as UnitsRouteOptions['projectServerRepo'],
    serverRepo: { findByName: () => null } as unknown as UnitsRouteOptions['serverRepo'],
    sidekickLoader: { findByName: () => null } as unknown as UnitsRouteOptions['sidekickLoader'],
    unitTypeLoader: { get: () => undefined } as unknown as UnitsRouteOptions['unitTypeLoader'],
    muxDriverRegistry: { resolve: vi.fn() } as unknown as UnitsRouteOptions['muxDriverRegistry'],
  };
}

beforeEach(() => {
  db = openDatabase(':memory:');
  taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  threadRepo = new SqliteThreadRepository(db);
  const closer: ThreadRunCloser = {
    holdsBatch: () => false,
    assertCloseable: vi.fn(),
    stopSteps: vi.fn(async () => []),
    close: vi.fn(async () => undefined),
    reopen: vi.fn(),
  };
  gate = new ThreadGate(threadRepo, new KeyedMutex());
  threadArchiveService = new ThreadArchiveService(threadRepo, closer, NO_CONVERSATIONS, gate);
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')").run();
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('unit execution in a project that is being deleted', () => {
  it('refuses execute and follow-up with 409 project_closing', async () => {
    const root = threadRepo.create({ projectId: 1, parentId: null, title: 'root' });
    const reopen = await gate.closeProject(1, () => false);
    const app = Fastify();
    await app.register(unitsRoutes, makeOptions());

    for (const [url, payload] of [['execute', { taskId: root.id }], ['follow-up', { taskId: root.id, comment: 'go on' }]] as const) {
      const answer = await app.inject({ method: 'POST', url: `/api/units/1/${url}`, payload });
      expect([answer.statusCode, answer.json().code]).toEqual([409, 'project_closing']);
    }
    reopen();
  });
});

describe('unit execution in a family that is being archived or deleted', () => {
  it('refuses execute and follow-up with 409 thread_closing', async () => {
    const root = threadRepo.create({ projectId: 1, parentId: null, title: 'root' });
    const app = Fastify();
    await app.register(unitsRoutes, makeOptions());

    await gate.withBatchStopped(root.id, {
      holdsBatch: () => true,
      check: () => {},
      stop: async () => {
        for (const [url, payload] of [['execute', { taskId: root.id }], ['follow-up', { taskId: root.id, comment: 'go on' }]] as const) {
          const answer = await app.inject({ method: 'POST', url: `/api/units/1/${url}`, payload });
          expect([answer.statusCode, answer.json().code]).toEqual([409, 'thread_closing']);
        }
        return [];
      },
      work: async () => {},
    });
  });
});

describe('unit execution of a child whose parent thread is archived', () => {
  it('refuses execute and follow-up with 409 parent_archived and leaves tasks whose parent is not archived working', async () => {
    const root = threadRepo.create({ projectId: 1, parentId: null, title: 'root' });
    const child = threadRepo.create({ projectId: 1, parentId: root.id, title: 'child' });
    threadRepo.markArchived(root.id, false);
    const app = Fastify();
    await app.register(unitsRoutes, makeOptions());
    await app.ready();

    const executeRes = await app.inject({
      method: 'POST', url: '/api/units/1/execute', payload: { taskId: child.id },
    });
    expect(executeRes.statusCode).toBe(409);
    expect(executeRes.json()).toEqual({
      error: `Parent thread ${root.id} is archived; restore the parent thread first`,
      code: 'parent_archived',
    });
    expect(executeStarted).not.toHaveBeenCalled();

    const followUpRes = await app.inject({
      method: 'POST', url: '/api/units/1/follow-up', payload: { taskId: child.id, comment: 'go on' },
    });
    expect(followUpRes.statusCode).toBe(409);
    expect(followUpRes.json()).toEqual({
      error: `Parent thread ${root.id} is archived; restore the parent thread first`,
      code: 'parent_archived',
    });
    expect(followUpStarted).not.toHaveBeenCalled();

    const rootExecute = await app.inject({
      method: 'POST', url: '/api/units/1/execute', payload: { taskId: root.id },
    });
    expect(rootExecute.statusCode).toBe(200);
    expect(execute).toHaveBeenCalledWith(1, root.id, { force: false });
    expect(executeStarted).toHaveBeenCalledTimes(1);

    const rootFollowUp = await app.inject({
      method: 'POST', url: '/api/units/1/follow-up', payload: { taskId: root.id, comment: 'go on' },
    });
    expect(rootFollowUp.statusCode).toBe(200);
    expect(followUp).toHaveBeenCalledWith(1, root.id, 'go on', { phaseNames: [] });
    expect(followUpStarted).toHaveBeenCalledTimes(1);
  });
});
