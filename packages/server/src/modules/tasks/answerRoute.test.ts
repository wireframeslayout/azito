import { runOf, withRunKeys, type WithTaskKeyedRepo } from './testing/runKeyedTaskRepo';
import { withThreadArchive } from './testing/threadArchiveRoute';
import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import tasksRoutes from './routes';
import type { TasksRouteOptions } from './routes';
import type { Task } from './Task';
import type { FollowUpOptions } from './execution/ExecuteTaskUseCase';
import { ExecutionGatePendingApprovalError } from './execution/ExecutionGate';
import { OutdatedStartError } from './execution/OutdatedStartError';
import { TaskNotFoundError } from './execution/TaskNotFoundError';
import { ThreadError } from '../threads/Thread';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { noAutomation } from '../../app/testing/noAutomation';
import { UNGUARDED_FOLDERS } from './testing/unguardedFolders';

// POST /api/tasks/:id/answer — Issue #328 sixth-round review finding 1:
// the route used to clear task.pendingQuestions and fire followUp()
// (`.catch(() => {})`) BEFORE knowing whether the untrusted-input execution
// gate would block it. A block then lost both the question record (needed
// to resubmit) and the human's answer text, while the client had already
// been told `{ ok: true }`. These tests assert the fix: the gate is checked
// synchronously first, and a block leaves pendingQuestions/task.status
// untouched and returns 409 instead.

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 1,
    projectId: 10,
    unitId: 20,
    serverName: 'test-server',
    title: 'Test task',
    description: null,
    status: 'waiting_input',
    runEngine: overrides.runEngine ?? 'legacy',
    runStarted: overrides.runStarted ?? !['open', 'pending_approval'].includes(overrides.status ?? 'waiting_input'),
    currentPhase: 'implementing',
    selfReviewCount: 0,
    priority: 0,
    tmuxWindow: 'task-1',
    selfReviewMaxAttempts: null,
    requirePlanApproval: true,
    source: 'local',
    sourceRef: null,
    worktreePath: null,
    worktreeBranch: null,
    baseBranch: null,
    targetBranch: null,
    skipPr: false,
    workingDirectory: null,
    branch: null,
    planMarkdown: null,
    pendingQuestions: JSON.stringify([{ text: 'Which approach?', type: 'text' }]),
    changedFiles: null,
    summaryJson: null,
    prUrl: null,
    agentSessionId: null,
    inputTrust: 'untrusted',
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

function makeOpts(existingTask: Task, opts: { gateAllows: boolean }): { opts: WithTaskKeyedRepo<TasksRouteOptions>; task: Task } {
  // Stateful findById (same pattern as approveExecution.routes.test.ts):
  // taskRepo.update()/updateStatus() mutate this object in place, so a test
  // can assert the row's state AFTER the route handler runs.
  const task: Task = { ...existingTask };

  const enforceExecutionGate = vi.fn(() => {
    if (!opts.gateAllows) {
      throw new ExecutionGatePendingApprovalError(task.id);
    }
    return { project: null, projectServer: null };
  });
  const logRepo = {
    findByTask: vi.fn(() => []), findByRun: vi.fn(() => []), findByUnit: vi.fn(() => []), append: vi.fn(),
  };

  const routeOpts: WithTaskKeyedRepo<TasksRouteOptions> = {
    taskRepo: {
      findAll: vi.fn(() => []),
      findByProject: vi.fn(() => []),
      findByUnit: vi.fn(() => []),
      findByStatus: vi.fn(() => []),
      findAgentSessionIdsByServer: vi.fn(() => new Set<string>()),
      findById: vi.fn((id: number) => (id === task.id ? task : null)),
      create: vi.fn(() => 2),
      update: vi.fn((_id: number, data: Partial<Task>) => Object.assign(task, data)),
      updateStatus: vi.fn((_id: number, status: Task['status']) => { task.status = status; }),
      updateCurrentPhase: vi.fn(),
      recordDecisionTransition: vi.fn((_run, data, unitId, content) => {
        Object.assign(task, data);
        logRepo.append(1, unitId, 'status_change', content);
        return true;
      }),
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
    logRepo,
    executeTaskUseCase: {
      stopByTaskId: vi.fn(() => false),
      execute: vi.fn(),
      followUp: vi.fn(async (_unitId: number, _taskId: number, _comment: string, options?: FollowUpOptions) => {
        const run = runOf(task.id);
        options?.transition?.(task, run);
        options?.onStarted?.(task, run);
      }),
      enforceExecutionGate,
      events: { on: vi.fn(), off: vi.fn(), emit: vi.fn() },
    } as unknown as TasksRouteOptions['executeTaskUseCase'],
    unitRepo: {
      findAll: vi.fn(() => []),
      findById: vi.fn(() => ({ id: 20, name: 'Unit', unitType: 'devops', systemPrompt: null, selfReviewMaxAttempts: 2, reviewSubagent: null, implementSubagent: null, phaseConfig: null, workerType: 'claude', workerModel: 'opus', workerExtraArgs: null, workerExecutionMode: 'tmux-pipe' as const, workerRuntime: 'tui' as const, sleepAfterPush: false, createdAt: '', updatedAt: '' })),
      create: vi.fn(() => 20),
      update: vi.fn(),
      delete: vi.fn(),
    },
    muxDriverRegistry: { resolve: vi.fn(() => ({
      listSessions: vi.fn(async () => []),
      createSession: vi.fn(async () => ({ result: { stdout: '', stderr: '', code: 0 }, windowName: 'w' })),
      createWindow: vi.fn(async () => ({ result: { stdout: '', stderr: '', code: 0 }, windowName: 'task-1' })),
      killWindow: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
      sendKeys: vi.fn(async () => {}),
      checkPaneExists: vi.fn(async () => true),
      killPane: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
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
    worktreeServiceFactory: { create: vi.fn() } as unknown as TasksRouteOptions['worktreeServiceFactory'],
    transportFactory: { getTransport: vi.fn(() => ({})) } as unknown as TasksRouteOptions['transportFactory'],
    windowRepo: {
      findByTaskIds: vi.fn(() => new Map()),
      add: vi.fn(() => 100),
      findChatNumber: vi.fn(() => null),
      adoptForTask: vi.fn(),
      findAll: vi.fn(() => []),
      findById: vi.fn(() => undefined),
      findByProject: vi.fn(() => []),
      findByTask: vi.fn(() => []),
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
      resumeLegacySession: vi.fn(async () => ({ windowName: 'task-1' })),
    } as unknown as TasksRouteOptions['respawnService'],
    taskRestoreService: { restore: vi.fn(async () => ({ tmuxTarget: 'azito:task-1.1', worktreePath: null })) } as unknown as TasksRouteOptions['taskRestoreService'],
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
  return { opts: routeOpts, task };
}

describe('POST /api/tasks/:id/answer — untrusted-input execution gate (Issue #328 sixth-round review)', () => {
  it('blocked by the gate: returns 409, leaves pendingQuestions and task.status untouched, never calls followUp', async () => {
    const originalTask = makeTask();
    const { opts, task } = makeOpts(originalTask, { gateAllows: false });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/1/answer',
      payload: { answers: [{ index: 0, value: 'Option A' }] },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'execution_pending_approval' });

    // Nothing was consumed: pendingQuestions survives so the same screen can
    // resubmit once a human approves, and status is whatever
    // enforceExecutionGate itself set (not overwritten by this route).
    expect(task.pendingQuestions).toBe(originalTask.pendingQuestions);
    expect(opts.taskRepo.update).not.toHaveBeenCalled();
    expect(opts.executeTaskUseCase.followUp).not.toHaveBeenCalled();
    // 'resume_await_answer', not plain 'resume' (Issue #328 seventh-round
    // review symptom A): approving this block must not auto-resume via
    // resumeStateMachine() — see Task.pendingOperation's transition table.
    expect(opts.executeTaskUseCase.enforceExecutionGate).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ operation: 'resume_await_answer' }));
  });

  it('allowed by the gate: clears pendingQuestions, logs the answers, and calls followUp with the answer text', async () => {
    const originalTask = makeTask({ executionApprovedFingerprintHash: 'matching-hash' });
    const { opts, task } = makeOpts(originalTask, { gateAllows: true });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/1/answer',
      payload: { answers: [{ index: 0, value: 'Option A' }] },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    expect(task.pendingQuestions).toBeNull();
    expect(opts.logRepo.append).toHaveBeenCalledWith(1, 20, 'status_change', expect.objectContaining({ status: 'answers_submitted' }));
    expect(opts.executeTaskUseCase.followUp).toHaveBeenCalledTimes(1);
    // An answer goes on with the same run: its count of self-reviews is kept (#803).
    expect(vi.mocked(opts.executeTaskUseCase.followUp).mock.calls[0][3]).toEqual(
      expect.objectContaining({ answersQuestion: true, expected: { run: runOf(1), statuses: ['waiting_input', 'review'], pendingQuestions: originalTask.pendingQuestions } }),
    );
    const [, , followUpComment] = (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(followUpComment).toContain('Option A');
  });

  it('a follow-up rejection before it starts is not swallowed: returns 500, records the answer, and leaves the task waiting', async () => {
    const originalTask = makeTask({ executionApprovedFingerprintHash: 'matching-hash' });
    const { opts, task } = makeOpts(originalTask, { gateAllows: true });
    (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('tmux window creation failed'));
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/1/answer',
      payload: { answers: [{ index: 0, value: 'Option A' }] },
    });

    expect(res.statusCode).toBe(500);
    expect(task.status).toBe('waiting_input');
    expect(task.pendingQuestions).toBe(originalTask.pendingQuestions);
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'command', expect.objectContaining({ type: 'approved_operation_failed' }));
    // The use case records the answer text itself as soon as it fixes the run; the route does not write it a second time.
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'user_comment', expect.anything());
  });

  it('returns 409 with the thread error code when follow-up start finds the thread archived', async () => {
    const originalTask = makeTask({ executionApprovedFingerprintHash: 'matching-hash' });
    const { opts, task } = makeOpts(originalTask, { gateAllows: true });
    (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      task.status = 'archived';
      throw new ThreadError('thread_archived', 'Thread 1 is archived; restore the thread first');
    });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/1/answer',
      payload: { answers: [{ index: 0, value: 'Option A' }] },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'Thread 1 is archived; restore the thread first', code: 'thread_archived' });
    expect(task.status).toBe('archived');
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'command', expect.objectContaining({ type: 'approved_operation_failed' }));
  });

  it('returns 404 when the task disappeared before the answer could start', async () => {
    const originalTask = makeTask({ executionApprovedFingerprintHash: 'matching-hash' });
    const { opts, task } = makeOpts(originalTask, { gateAllows: true });
    (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new TaskNotFoundError());
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/1/answer',
      payload: { answers: [{ index: 0, value: 'Option A' }] },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Task not found' });
    expect(task.status).toBe('waiting_input');
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'user_comment', expect.anything());
  });

  it('waits to reply until followUp has marked the task in progress and written the answer record', async () => {
    const originalTask = makeTask({ executionApprovedFingerprintHash: 'matching-hash' });
    const { opts, task } = makeOpts(originalTask, { gateAllows: true });
    let followUpCalled!: () => void;
    const called = new Promise<void>((resolve) => { followUpCalled = resolve; });
    let start!: () => void;
    (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mockImplementationOnce(
      (_unitId: number, _taskId: number, _comment: string, options?: FollowUpOptions) => new Promise<void>((resolve) => {
        followUpCalled();
        start = () => {
          options?.transition?.(task, runOf(1));
          task.status = 'in_progress';
          options?.onStarted?.(task, runOf(1));
          resolve();
        };
      }),
    );
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const response = app.inject({
      method: 'POST',
      url: '/api/tasks/1/answer',
      payload: { answers: [{ index: 0, value: 'Option A' }] },
    });
    await called;
    let replied = false;
    void response.then(() => { replied = true; });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(replied).toBe(false);
    expect(task.pendingQuestions).toBe(originalTask.pendingQuestions);
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'status_change', expect.objectContaining({ status: 'answers_submitted' }));

    start();
    const res = await response;
    expect(res.statusCode).toBe(200);
    expect(task.pendingQuestions).toBeNull();
    expect(task.status).toBe('in_progress');
    expect(opts.logRepo.append).toHaveBeenCalledWith(1, 20, 'status_change', expect.objectContaining({ status: 'answers_submitted' }));
  });

  it('returns 409 answer_outdated and writes nothing when the answer waited and the run or status changed', async () => {
    const originalTask = makeTask({ executionApprovedFingerprintHash: 'matching-hash' });
    const { opts, task } = makeOpts(originalTask, { gateAllows: true });
    (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new OutdatedStartError(1, 'run 9 was replaced'),
    );
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/1/answer',
      payload: { answers: [{ index: 0, value: 'Option A' }] },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'answer_outdated' });
    expect(task.status).toBe('waiting_input');
    expect(task.pendingQuestions).toBe(originalTask.pendingQuestions);
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'status_change', expect.objectContaining({ status: 'answers_submitted' }));
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
  });

  it('returns 409 execution_pending_approval and does not overwrite the pending state when the gate blocks once the lock is held', async () => {
    const originalTask = makeTask({ executionApprovedFingerprintHash: 'matching-hash' });
    const { opts, task } = makeOpts(originalTask, { gateAllows: true });
    (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      task.status = 'pending_approval';
      task.pendingOperation = 'follow_up';
      throw new ExecutionGatePendingApprovalError(1);
    });
    const app = Fastify();
    await app.register(tasksRoutes, withThreadArchive(withRunKeys(opts)));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/1/answer',
      payload: { answers: [{ index: 0, value: 'Option A' }] },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'execution_pending_approval' });
    expect(task).toMatchObject({ status: 'pending_approval', pendingOperation: 'follow_up' });
    expect(task.pendingQuestions).toBe(originalTask.pendingQuestions);
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'command', expect.objectContaining({ type: 'approved_operation_failed' }));
  });
});
