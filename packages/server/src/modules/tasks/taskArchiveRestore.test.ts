import { withRunKeys, type WithTaskKeyedRepo } from './testing/runKeyedTaskRepo';
import { withThreadArchive } from './testing/threadArchiveRoute';
import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import tasksRoutes from './routes';
import type { TasksRouteOptions } from './routes';
import type { Task } from './Task';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { noAutomation } from '../../app/testing/noAutomation';
import { UNGUARDED_FOLDERS } from './testing/unguardedFolders';

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 1,
    projectId: 10,
    unitId: 20,
    serverName: 'test-server',
    title: 'Test task',
    description: null,
    status: 'open',
    runEngine: overrides.runEngine ?? 'legacy',
    runStarted: overrides.runStarted ?? !['open', 'pending_approval'].includes(overrides.status ?? 'open'),
    currentPhase: null,
    selfReviewCount: 0,
    priority: 0,
    tmuxWindow: 'task-1',
    selfReviewMaxAttempts: null,
    requirePlanApproval: false,
    source: 'local',
    sourceRef: null,
    worktreePath: '/work/.worktrees/task-1',
    worktreeBranch: 'feat/test',
    baseBranch: 'main',
    targetBranch: null,
    skipPr: false,
    workingDirectory: null,
    branch: 'feat/test',
    planMarkdown: null,
    pendingQuestions: null,
    changedFiles: null,
    summaryJson: null,
    prUrl: null,
    agentSessionId: null,
    inputTrust: 'trusted',
    executionApprovedFingerprintHash: null,
    pendingOperation: null,
    pendingOperationWindowId: null,
    pendingOperationPriorStatus: null,
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
  sleepAfterPush: null,
    createdByKind: 'operator',
    createdById: null,
    createdViaGeneration: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeOpts(taskOverrides?: Partial<Task>): WithTaskKeyedRepo<TasksRouteOptions> {
  const task = makeTask(taskOverrides);
  return {
    taskRepo: {
      findAll: vi.fn(() => [task]),
      findByProject: vi.fn(() => [task]),
      findByUnit: vi.fn(() => []),
      findByStatus: vi.fn(() => []),
      findAgentSessionIdsByServer: vi.fn(() => new Set<string>()),
      findById: vi.fn((id: number) => (id === task.id ? task : null)),
      create: vi.fn(() => 1),
      update: vi.fn((id: number, data: Partial<Task>) => { Object.assign(task, data); }),
      updateStatus: vi.fn(),
      updateCurrentPhase: vi.fn(),
      touch: vi.fn(),
      delete: vi.fn(),
      consumePendingApproval: vi.fn(() => false),
      findDecisionAnswerId: vi.fn(() => null),
      approvalRound: vi.fn(() => 0),
      recordExecutionGateBlock: vi.fn(() => true),
      preApproveExecution: vi.fn(() => true),
      countChildren: vi.fn(() => 0),
      countChildrenInGeneration: vi.fn(() => 0),
      clearTmuxWindowIfMatches: vi.fn(() => true),
      stepsHold: vi.fn(() => null),
    batchOwner: vi.fn(() => null),
    holdsBatch: vi.fn(() => false),
      updateStatusIfWindowMatches: vi.fn(() => true),
    },
    projectRepo: {
      findAll: vi.fn(() => []),
      findById: vi.fn(() => ({ id: 10, name: 'P', slug: 'p', description: null, repositoryUrl: null, defaultBranch: 'main', sidekickPrompt: null, icon: null, color: null, defaultUnitId: 20, servers: [], repositories: [], windows: [], createdAt: '', updatedAt: '' })),
      create: vi.fn(() => 10),
      update: vi.fn(),
      delete: vi.fn(),
      addRepository: vi.fn(() => 1),
      findRepositoryById: vi.fn(() => null),
      updateRepositoryToken: vi.fn(),
      updateRepository: vi.fn(),
      removeRepository: vi.fn(),
      findRepositoryCredentialsByIds: vi.fn(() => []),
    },
    projectServerRepo: {
      findByProject: vi.fn(() => [{ projectId: 10, serverName: 'test-server', workingDirectory: '/work', branch: 'main', tmuxSession: 'azito', inputPolicy: 'manual-approval' as const, distributeCode: false, distributionRepositoryId: null }]),
      findByProjects: vi.fn(() => new Map()),
      findByServer: vi.fn(() => []),
      find: vi.fn(() => ({ projectId: 10, serverName: 'test-server', workingDirectory: '/work', branch: 'main', tmuxSession: 'azito', inputPolicy: 'manual-approval' as const, distributeCode: false, distributionRepositoryId: null })),
      upsert: vi.fn(),
      remove: vi.fn(),
    },
    logRepo: {
      findByTask: vi.fn(() => []), findByRun: vi.fn(() => []),
      findByUnit: vi.fn(() => []),
      append: vi.fn(),
    },
    executeTaskUseCase: {
      stopByTaskId: vi.fn(() => false),
      startSettled: vi.fn(async () => null),
      execute: vi.fn(),
      followUp: vi.fn(),
      events: { on: vi.fn(), off: vi.fn(), emit: vi.fn() },
    } as unknown as TasksRouteOptions['executeTaskUseCase'],
    unitRepo: {
      findAll: vi.fn(() => []),
      findById: vi.fn(() => null),
      create: vi.fn(() => 20),
      update: vi.fn(),
      delete: vi.fn(),
    },
    muxDriverRegistry: { resolve: vi.fn(() => ({
      listSessions: vi.fn(async () => []),
      createSession: vi.fn(async () => ({ result: { stdout: '', stderr: '', code: 0 }, windowName: 'w' })),
      createWindow: vi.fn(async () => ({ result: { stdout: '', stderr: '', code: 0 }, windowName: 'task-1' })),
      killWindow: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
      closeWindow: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
      sendKeys: vi.fn(async () => {}),
      checkPaneExists: vi.fn(async () => true),
      windowExists: vi.fn(async () => true),
      killPane: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
      resolvePane: vi.fn(async () => '%0'),
      listPanesByRef: vi.fn(async () => [{ ordinal: 1, handle: '%0', title: '', command: 'bash', active: true }]),
    })) } as unknown as TasksRouteOptions['muxDriverRegistry'],
    serverRepo: {
      findAll: vi.fn(() => []),
      findByName: vi.fn(() => ({ name: 'test-server', type: 'local' as const, host: '', agentPort: null, agentToken: null, agentVersion: null, sshHost: null, hostProfile: null, sshHostFingerprint: null, defaultMux: 'tmux' as const, muxRuntime: 'system' as const, isolationIntent: false, isolationVerifiedAt: null, isolationReport: null, isolationCleanupReport: null, maxChats: 8, createdAt: '' })),
      create: vi.fn(),
      update: vi.fn(),
      updateAgentVersion: vi.fn(), updateHostProfile: vi.fn(),
      updateFingerprint: vi.fn(),
      clearFingerprint: vi.fn(), updateIsolationIntent: vi.fn(),
      findMetaByNames: vi.fn(() => []),
      delete: vi.fn(),
      setMaxChats: vi.fn(),
    },
    worktreeServiceFactory: {
      create: vi.fn(() => ({
        create: vi.fn(async () => ({ path: '/work/.worktrees/task-1', branch: 'feat/test' })),
        remove: vi.fn(async () => {}),
      })),
    } as unknown as TasksRouteOptions['worktreeServiceFactory'],
    transportFactory: {
      getTransport: vi.fn(() => ({})),
      hostProfileFor: vi.fn(() => null),
    } as unknown as TasksRouteOptions['transportFactory'],
    windowRepo: {
      findByTaskIds: vi.fn(() => new Map()),
      add: vi.fn(() => 100),
      findChatNumber: vi.fn(() => null),
      adoptForTask: vi.fn(),
      findAll: vi.fn(() => []),
      findById: vi.fn(() => undefined),
      findByProject: vi.fn(() => []),
      findByTask: vi.fn(() => [{ id: 50, ownerType: 'task' as const, taskId: 1, isPrimary: true, serverName: 'test-server', tmuxTarget: 'azito:task-1.1', label: 'task-1', labelSource: 'auto' as const, windowType: 'agent' as const, workerType: 'claude', workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: null, paneLayout: null, sleeping: false, messagingEnabled: false, projectId: null, createdAt: '' }]),
      findAgentSessionIdsByServer: vi.fn(() => new Set<string>()),
      findByServerAndTarget: vi.fn(() => undefined),
      findByServerAndRef: vi.fn(() => undefined),
      findByServer: vi.fn(() => []),
      findByServerAndSession: vi.fn(() => []),
      update: vi.fn(),
      updateAgentSessionIdByWindow: vi.fn(), updateClaudeSessionByPane: vi.fn(),
      remove: vi.fn(),
      removeByServerAndTarget: vi.fn(() => 0),
      updatePaneLayout: vi.fn(),
      recordClaudeReport: vi.fn(),
      findClaudeReports: vi.fn(() => []),
      now: vi.fn(() => '2026-01-01 00:00:00'),
    },
    respawnService: {
      respawn: vi.fn(async () => ({ tmuxTarget: 'azito:task-1.1' })),
    } as unknown as TasksRouteOptions['respawnService'],
    taskRestoreService: {
      restore: vi.fn(async () => ({ tmuxTarget: 'azito:task-1.1', worktreePath: '/work/.worktrees/task-1' })),
    } as unknown as TasksRouteOptions['taskRestoreService'],
    unitTypeLoader: { getOrThrow: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases: [] })) } as unknown as TasksRouteOptions['unitTypeLoader'],
    sidekickLoader: { get: vi.fn(() => undefined) } as unknown as TasksRouteOptions['sidekickLoader'],
    projectSecretRepo: { findByProject: vi.fn(() => []) } as unknown as TasksRouteOptions['projectSecretRepo'],
    auditLogService: { record: vi.fn() } as unknown as TasksRouteOptions['auditLogService'],
    originationService: { create: vi.fn(() => 1) } as unknown as TasksRouteOptions['originationService'],
    taskTokenRepo: { issue: vi.fn(), verify: vi.fn(() => false), revokeAllForTask: vi.fn(() => 0), issueNextGeneration: vi.fn(), getActiveGeneration: vi.fn(() => null) } as unknown as TasksRouteOptions['taskTokenRepo'],
    destroyPrimaryTaskWindow: vi.fn(async (_taskId, _windowName, _serverName, _target, _reason, kill, onDestroyed) => {
      const result = await kill();
      onDestroyed();
      return { success: result.code === 0, alreadyGone: false, result };
    }),
    scopedAuthEnabled: true,
    taskTempFiles: new TaskTempFiles('/tmp', 'linux'),
    folders: UNGUARDED_FOLDERS,
    threadArchiveService: {} as TasksRouteOptions['threadArchiveService'],
    stopStepRuns: async () => [],
    threadGate: {} as TasksRouteOptions['threadGate'],
    threadConversations: { adoptLoose: () => 0 },
    deleteThread: noAutomation,
  };
}

describe('POST /api/tasks/:id/archive', () => {
  it('archives a task: stops execution, cleans up, removes windows, sets status to archived', async () => {
    const opts = makeOpts({ status: 'open' });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/1/archive' });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toEqual({ ok: true });
    expect(opts.executeTaskUseCase.stopByTaskId).toHaveBeenCalledWith(1);
    expect(opts.windowRepo.remove).toHaveBeenCalledWith(50);
    expect(opts.taskRepo.update).toHaveBeenCalledWith(1, { status: 'archived' });
  });

  it('returns ok when task is already archived (idempotent)', async () => {
    const opts = makeOpts({ status: 'archived' });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/1/archive' });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toEqual({ ok: true });
    expect(opts.executeTaskUseCase.stopByTaskId).not.toHaveBeenCalled();
  });

  it('returns 404 when task does not exist', async () => {
    const opts = makeOpts();
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/999/archive' });

    expect(res.statusCode).toBe(404);
  });

  // Issue #328: archiving a `pending_approval` task used to overwrite
  // `status` to 'archived' while leaving `pendingOperation` set — the same
  // "changes status without consuming the pending approval" bug PUT
  // /api/tasks/:id's pending_approval guard already closed for arbitrary
  // status edits. That left the task un-approvable (GET
  // .../execution-approval 404s once status isn't 'pending_approval') AND
  // un-restorable (checkExecutionGate still blocks on the leftover
  // pendingOperation) — permanently stuck. The fix consumes the pending
  // approval as a denial atomically before archiving, via the SAME
  // denyPendingApproval() path POST /api/tasks/:id/approve-execution's
  // denial branch uses; the row is written 'failed' there and 'archived'
  // only by the final updateRun after cleanup (logged and audited as
  // 'archived').
  it('consumes a pending approval as a denial before archiving a task stuck in pending_approval (Issue #328)', async () => {
    const opts = makeOpts({
      status: 'pending_approval',
      pendingOperation: 'execute',
      pendingOperationWindowId: null,
      pendingOperationPriorStatus: 'open',
    });
    // Stateful consumePendingApproval mock (mirrors executionApprovalRoute.
    // test.ts's makeStatefulOpts pattern) — the base fixture's `vi.fn(() =>
    // false)` would make this test indistinguishable from "the approval was
    // never consumed", which is exactly the bug this test guards against.
    const task = opts.taskRepo.findById(1) as Task;
    opts.taskRepo.consumePendingApproval = vi.fn((id: number, fields: { status?: Task['status']; executionApprovedFingerprintHash?: string }) => {
      if (id !== 1 || task.status !== 'pending_approval' || task.pendingOperation === null) return false;
      Object.assign(task, {
        ...(fields.status !== undefined ? { status: fields.status } : {}),
        ...(fields.executionApprovedFingerprintHash !== undefined ? { executionApprovedFingerprintHash: fields.executionApprovedFingerprintHash } : {}),
        pendingOperation: null,
        pendingOperationWindowId: null,
        pendingOperationPriorStatus: null,
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
  sleepAfterPush: null,
      });
      return true;
    });

    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/1/archive' });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toEqual({ ok: true });
    expect(opts.taskRepo.consumePendingApproval).toHaveBeenCalledWith(1, { approvalRound: 0, status: 'failed', decisionAnswerId: null });
    expect(opts.logRepo.append).toHaveBeenCalledWith(1, 20, 'status_change', { status: 'archived', reason: 'execution_denied' });
    // Not left stuck: pendingOperation is cleared and status actually landed
    // on 'archived' — neither the un-approvable nor un-restorable dead end
    // the pre-fix code left behind.
    expect(task.pendingOperation).toBeNull();
    expect(task.status).toBe('archived');
    // Issue #28 Phase E follow-up: archive-triggered denials go through the
    // same denyPendingApproval() audit path as an explicit Deny.
    expect(opts.auditLogService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorClass: 'operator',
        event: 'execution.denied',
        detail: expect.objectContaining({ taskId: 1, operation: 'execute', targetStatus: 'archived' }),
      }),
    );
  });

  it('returns 409 without archiving when the pending approval was already resolved by a concurrent request', async () => {
    const opts = makeOpts({
      status: 'pending_approval',
      pendingOperation: 'execute',
      pendingOperationWindowId: null,
      pendingOperationPriorStatus: 'open',
    });
    opts.taskRepo.consumePendingApproval = vi.fn(() => false);
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/1/archive' });

    expect(res.statusCode).toBe(409);
    expect(opts.executeTaskUseCase.stopByTaskId).not.toHaveBeenCalled();
    expect(opts.taskRepo.update).not.toHaveBeenCalled();
  });
});

describe('POST /api/tasks/:id/restore', () => {
  it('restores an archived task via taskRestoreService', async () => {
    const opts = makeOpts({ status: 'archived' });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/1/restore' });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toEqual({ ok: true, tmuxTarget: 'azito:task-1.1', worktreePath: '/work/.worktrees/task-1' });
    expect(opts.taskRestoreService.restore).toHaveBeenCalled();
  });

  it('returns 400 when task is not archived', async () => {
    const opts = makeOpts({ status: 'open' });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/1/restore' });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.payload)).toEqual({ error: "Task status 'open' is not restorable" });
  });

  it('returns 500 when restore fails', async () => {
    const opts = makeOpts({ status: 'archived' });
    (opts.taskRestoreService.restore as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Server unreachable'));
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/1/restore' });

    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.payload)).toEqual({ error: 'Server unreachable' });
  });

  it('returns 409 parent_archived when the parent thread is archived', async () => {
    const opts = makeOpts({ status: 'archived' });
    const thread = (id: number, parentId: number | null) => ({
      id, title: 't', projectId: 10, parentId, mainSessionId: null,
      archivedAt: '2026-01-01T00:00:00Z', archivedWithParent: false, createdAt: '', updatedAt: '',
    });
    const threadRepo = {
      find: vi.fn((id: number) => (id === 1 ? thread(1, 2) : id === 2 ? thread(2, null) : null)),
    } as unknown as NonNullable<Parameters<typeof withThreadArchive>[1]>;
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts), threadRepo));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/1/restore' });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'Parent thread 2 is archived; restore the parent thread first', code: 'parent_archived' });
    expect(opts.taskRestoreService.restore).not.toHaveBeenCalled();
  });

  it('returns 404 when task does not exist', async () => {
    const opts = makeOpts();
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/tasks/999/restore' });

    expect(res.statusCode).toBe(404);
  });
});

describe('PUT /api/tasks/:id', () => {
  const archivedParentThreadRepo = (): NonNullable<Parameters<typeof withThreadArchive>[1]> => {
    const thread = (id: number, parentId: number | null, archivedAt: string | null) => ({
      id, title: 't', projectId: 10, parentId, mainSessionId: null,
      archivedAt, archivedWithParent: false, createdAt: '', updatedAt: '',
    });
    return {
      find: vi.fn((id: number) => (id === 1 ? thread(1, 2, null) : id === 2 ? thread(2, null, '2026-01-01T00:00:00Z') : null)),
      list: vi.fn(() => []),
      hasOpenConversations: vi.fn(() => false),
    } as unknown as NonNullable<Parameters<typeof withThreadArchive>[1]>;
  };

  it('returns 409 parent_archived when changing the status of a child whose parent is archived', async () => {
    const opts = makeOpts({ status: 'open' });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts), archivedParentThreadRepo()));
    await app.ready();

    const res = await app.inject({ method: 'PUT', url: '/api/tasks/1', payload: { status: 'in_progress' } });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'Parent thread 2 is archived; restore the parent thread first', code: 'parent_archived' });
    expect(opts.taskRepo.update).not.toHaveBeenCalled();
  });

  it('allows archiving a child whose parent is archived and allows edits that do not change status', async () => {
    const opts = makeOpts({ status: 'open' });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts), archivedParentThreadRepo()));
    await app.ready();

    const titleRes = await app.inject({ method: 'PUT', url: '/api/tasks/1', payload: { title: 'renamed' } });
    expect(titleRes.statusCode).toBe(200);
    expect(opts.taskRepo.update).toHaveBeenCalledWith(1, expect.objectContaining({ title: 'renamed' }));

    const archiveRes = await app.inject({ method: 'PUT', url: '/api/tasks/1', payload: { status: 'archived' } });
    expect(archiveRes.statusCode).toBe(200);
    expect((opts.taskRepo.findById(1) as Task).status).toBe('archived');
  });
});
