// What the task routes answered before they moved onto the contract (#776). The snapshot is from that code. Real repositories
// on a database in memory; nothing is started on a machine.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import tasksRoutes, { type TasksRouteOptions } from '../modules/tasks/routes';
import { SqliteTaskRepository } from '../modules/tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../modules/tasks/tokens/SqliteTaskTokenRepository';
import { SqliteExecutionLogRepository } from '../modules/tasks/SqliteExecutionLogRepository';
import { TaskOriginationService } from '../modules/tasks/origination/TaskOriginationService';
import { SqliteProjectRepository } from '../modules/projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../modules/projects/SqliteProjectServerRepository';
import { SqliteWindowRepository } from '../modules/windows/SqliteWindowRepository';
import { SqliteThreadRepository } from '../modules/threads/SqliteThreadRepository';
import { ThreadConversations } from '../modules/threads/ThreadConversations';
import { withThreadArchive } from '../modules/tasks/testing/threadArchiveRoute';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';
import { noAutomation } from './testing/noAutomation';

let app: FastifyInstance;
let db: SqliteDatabase;

beforeAll(async () => {
  db = openDatabase(':memory:', { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  const windowRepo = new SqliteWindowRepository(db);
  const projectRepo = new SqliteProjectRepository(db, windowRepo);
  const projectServerRepo = new SqliteProjectServerRepository(db);
  const taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  const threadRepo = new SqliteThreadRepository(db);
  const logRepo = new SqliteExecutionLogRepository(db);
  projectRepo.create('P', 'p');
  const audit = { record: () => {} } as never;
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.principal = request.headers['x-who'] === 'task' ? { class: 'task', id: 1 } : { class: 'operator' };
  });
  await app.register(tasksRoutes, withThreadArchive({
    taskRepo, projectRepo, projectServerRepo, logRepo, windowRepo,
    unitRepo: { findById: (id: number) => (id === 1 ? { id: 1, name: 'U', unitType: 'x' } : null) },
    serverRepo: { findByName: () => null },
    muxDriverRegistry: {}, transportFactory: {}, worktreeServiceFactory: {}, respawnService: { resumeLegacySession: async () => ({ windowName: 'w' }) },
    taskRestoreService: { restore: async () => ({ tmuxTarget: 'azito:w', worktreePath: null }) },
    executeTaskUseCase: {
      stopByTaskId: () => {}, startSettled: async () => null, events: { emit: () => true }, enforceExecutionGate: () => {}, followUp: async () => {},
    },
    unitTypeLoader: { get: () => null }, sidekickLoader: {}, projectSecretRepo: { findByProject: () => [] },
    auditLogService: audit,
    originationService: new TaskOriginationService(taskRepo, audit),
    taskTokenRepo: { getActiveGeneration: () => null },
    destroyPrimaryTaskWindow: vi.fn(), scopedAuthEnabled: false,
    taskTempFiles: { cleanup: async () => {} },
    threadConversations: new ThreadConversations(db),
    deleteThread: noAutomation,
    stopStepRuns: async () => [],
  } as unknown as TasksRouteOptions, threadRepo));
});
afterAll(async () => {
  await app.close();
  db.close();
});

const task = '/api/tasks/1';
const CALLS: Call[] = [
  ['GET', '/api/tasks'],
  ['POST', '/api/tasks', { project_id: 1, title: 'one', description: 'd', priority: 2, source: 'local' }],
  ['POST', '/api/tasks', { project_id: 1, title: 'two', source: 'github', source_ref: 'o/r#1', unit_id: null, extra: 1 }],
  ['POST', '/api/tasks', { title: 'x' }],
  ['POST', '/api/tasks', { project_id: 9, title: 'x' }],
  ['POST', '/api/tasks', { project_id: 1, title: 'x', base_branch: 'origin/main' }],
  ['POST', '/api/tasks', { project_id: 1, title: 'x', source: 'zz' }],
  ['POST', '/api/tasks', { project_id: 1, title: 'x', review_subagent: { enabled: true } }],
  ['GET', '/api/tasks?project_id=1'],
  ['GET', '/api/tasks?status=open'],
  ['GET', '/api/tasks?unit_id=1'],
  ['GET', task],
  ['GET', '/api/tasks/99'],
  ['GET', `${task}/logs`],
  ['GET', '/api/tasks/99/logs'],
  ['GET', `${task}/health`],
  ['GET', '/api/tasks/99/health'],
  ['GET', `${task}/execution-approval`],
  ['GET', '/api/tasks/99/execution-approval'],
  ['POST', `${task}/approve-execution`, {}],
  ['POST', `${task}/approve-execution`, { approved: true }],
  ['POST', `${task}/approve-execution`, { approved: true, fingerprint: 'f', origin: 'zz' }],
  ['POST', '/api/tasks/99/approve-execution', { approved: true }],
  ['PUT', task, { title: 'renamed', priority: 1 }],
  ['PUT', task, { require_plan_approval: 'no' }],
  ['PUT', task, { base_branch: 'refs/heads/x' }],
  ['PUT', '/api/tasks/2', { require_plan_approval: false }],
  ['PUT', '/api/tasks/99', {}],
  ['POST', `${task}/children`, { title: 'child' }],
  ['POST', `${task}/children`, { title: 'child', description: 1 }],
  ['POST', `${task}/children`, {}],
  ['POST', `${task}/children`, { title: 'c', unit_id: 9 }],
  ['POST', '/api/tasks/99/children', { title: 'c' }],
  ['POST', `${task}/retry`],
  ['POST', '/api/tasks/99/retry'],
  ['POST', `${task}/answer`, { answers: [] }],
  ['POST', '/api/tasks/99/answer', { answers: [] }],
  ['PUT', task, { status: 'waiting_input' }],
  ['POST', `${task}/answer`, {}],
  ['POST', `${task}/answer`, { answers: [] }],
  ['POST', `${task}/recover-session`],
  ['POST', '/api/tasks/99/recover-session'],
  ['POST', `${task}/restore`],
  ['PUT', task, { status: 'failed' }],
  ['POST', `${task}/retry`],
  ['POST', `${task}/archive`],
  ['POST', `${task}/archive`],
  ['POST', '/api/tasks/99/archive'],
  ['POST', `${task}/restore`],
  ['POST', '/api/tasks/99/restore'],
  ['DELETE', '/api/tasks/2'],
  ['DELETE', '/api/tasks/99'],
  ['GET', '/api/tasks'],
];

describe('task routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, CALLS)).toMatchSnapshot();
  });

  it('treat unusual bodies the same', async () => {
    const calls = [
      ...bodyVariants('POST', '/api/tasks'),
      ...bodyVariants('PUT', task),
      ...bodyVariants('POST', `${task}/children`),
      ...bodyVariants('POST', `${task}/approve-execution`),
      ...bodyVariants('POST', `${task}/answer`),
      ['PUT', task] as Call,
      ['POST', `${task}/children`] as Call,
      ['POST', `${task}/approve-execution`] as Call,
      ['POST', `${task}/answer`] as Call,
    ];
    expect(await recordResponses(app, calls)).toMatchSnapshot();
  });
});
