import { runOf, withRunKeys, type WithTaskKeyedRepo } from '../tasks/testing/runKeyedTaskRepo';
import { describe, it, expect, vi } from 'vitest';
import { HostProfileError } from '../../shared/os/hostProfile';
import Fastify from 'fastify';
import unitsRoutes from './routes';
import type { UnitsRouteOptions } from './routes';
import type { Task } from '../tasks/Task';
import type { Unit } from './Unit';
import type { FollowUpOptions, StartCallbacks } from '../tasks/execution/ExecuteTaskUseCase';
import { ExecutionGatePendingApprovalError } from '../tasks/execution/ExecutionGate';
import { OutdatedStartError } from '../tasks/execution/OutdatedStartError';
import { TaskNotFoundError } from '../tasks/execution/TaskNotFoundError';
import { ThreadError } from '../threads/Thread';

// POST /api/units/:id/approve-plan — Issue #328 sixth-round review finding 1:
// the "rejected with feedback" and "approved" branches used to mutate
// task.status/currentPhase (and, for rejection, persist `feedback` into
// planMarkdown for the approved branch only — rejection feedback was never
// persisted anywhere) and THEN fire followUp()/resumeStateMachine() with
// `.catch(() => {})`. A gate block on that fire-and-forget call silently
// discarded `feedback` and left the task in a status that didn't match what
// actually happened. These tests assert the fix: the gate is checked
// synchronously first, before either branch mutates task state.

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 1,
    projectId: 10,
    unitId: 20,
    serverName: 'test-server',
    title: 'Test task',
    description: 'do the thing',
    status: 'phase_review',
    runEngine: overrides.runEngine ?? 'legacy',
    runStarted: overrides.runStarted ?? !['open', 'pending_approval'].includes(overrides.status ?? 'phase_review'),
    currentPhase: 'planning',
    selfReviewCount: 0,
    priority: 0,
    tmuxWindow: 'task-1',
    selfReviewMaxAttempts: null,
    requirePlanApproval: true,
    source: 'github',
    sourceRef: 'owner/repo#1',
    worktreePath: null,
    worktreeBranch: null,
    baseBranch: null,
    targetBranch: null,
    skipPr: false,
    workingDirectory: null,
    branch: null,
    planMarkdown: null,
    pendingQuestions: null,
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

function makeUnit(overrides: Partial<Unit> = {}): Unit {
  return {
    id: 20,
    name: 'unit',
    unitType: 'devops',
    systemPrompt: null,
    selfReviewMaxAttempts: 2,
    reviewSubagent: null,
    implementSubagent: null,
    phaseConfig: null,
    workerType: null,
    workerModel: null,
    workerExtraArgs: null,
    workerExecutionMode: 'tmux-pipe',
    workerRuntime: 'tui',
    sleepAfterPush: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeOpts(task: Task, unit: Unit, opts: { gateAllows: boolean }): { opts: WithTaskKeyedRepo<UnitsRouteOptions>; currentTask: () => Task } {
  let currentTask: Task = task;
  const enforceExecutionGate = vi.fn(() => {
    if (!opts.gateAllows) throw new ExecutionGatePendingApprovalError(task.id);
    return { project: null, projectServer: null };
  });
  const logRepo = {
    findByTask: vi.fn(() => []), findByRun: vi.fn(() => []), findByUnit: vi.fn(() => []), append: vi.fn(),
  };

  const routeOpts: WithTaskKeyedRepo<UnitsRouteOptions> = {
    unitRepo: {
      findAll: vi.fn(() => []),
      findById: vi.fn((id: number) => (id === unit.id ? unit : null)),
      create: vi.fn(() => unit.id),
      update: vi.fn(),
      delete: vi.fn(),
    },
    taskRepo: {
      findAll: vi.fn(() => []),
      findByProject: vi.fn(() => []),
      findByUnit: vi.fn(() => []),
      findByStatus: vi.fn(() => []),
      findAgentSessionIdsByServer: vi.fn(() => new Set<string>()),
      findById: vi.fn((id: number) => (id === task.id ? currentTask : null)),
      create: vi.fn(() => 2),
      update: vi.fn((id: number, data: Partial<Task>) => {
        if (id === task.id) currentTask = { ...currentTask, ...data };
      }),
      updateStatus: vi.fn((id: number, status: Task['status']) => {
        if (id === task.id) currentTask = { ...currentTask, status };
      }),
      updateCurrentPhase: vi.fn((id: number, phase: string) => {
        if (id === task.id) currentTask = { ...currentTask, currentPhase: phase };
      }),
      recordDecisionTransition: vi.fn((_run, data, unitId, content) => {
        currentTask = { ...currentTask, ...data };
        logRepo.append(1, unitId, 'status_change', content);
        return true;
      }),
      rejectPlanWithLog: vi.fn((_run, _plan, _answerId, unitId) => {
        currentTask = { ...currentTask, status: 'failed' };
        logRepo.append(1, unitId, 'status_change', { status: 'plan_rejected' });
        return true;
      }),
      touch: vi.fn(),
      delete: vi.fn(),
      // Not exercised by these approve-plan tests (approve-execution's
      // pendingOperation-consuming path lives in modules/tasks/routes.ts) —
      // stubbed only to satisfy ITaskRepository's shape.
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
    logRepo,
    executeTaskUseCase: {
      execute: vi.fn(async () => {}),
      followUp: vi.fn(async (_unitId: number, _taskId: number, _comment: string, options?: FollowUpOptions) => {
        const run = runOf(task.id);
        options?.transition?.(currentTask, run);
        options?.onStarted?.(currentTask, run);
      }),
      stop: vi.fn(),
      resumeStateMachine: vi.fn(async (_unitId: number, _run: unknown, options?: StartCallbacks) => {
        const run = runOf(task.id);
        options?.transition?.(currentTask, run);
        options?.onStarted?.(currentTask, run);
      }),
      enforceExecutionGate,
      events: { on: vi.fn(), off: vi.fn(), emit: vi.fn() },
    } as unknown as UnitsRouteOptions['executeTaskUseCase'],
    projectRepo: {
      findById: vi.fn(() => ({ id: task.projectId, defaultUnitId: null })),
    } as unknown as UnitsRouteOptions['projectRepo'],
    projectServerRepo: {
      find: vi.fn(() => null),
    } as unknown as UnitsRouteOptions['projectServerRepo'],
    serverRepo: {
      findByName: vi.fn(() => ({ name: 'test-server', type: 'local' as const, host: '', agentPort: null, agentToken: null, agentVersion: null, sshHost: null, sshHostFingerprint: null, defaultMux: 'tmux' as const, muxRuntime: 'system' as const, createdAt: '' })),
    } as unknown as UnitsRouteOptions['serverRepo'],
    sidekickLoader: {} as unknown as UnitsRouteOptions['sidekickLoader'],
    unitTypeLoader: { get: vi.fn(() => null) } as unknown as UnitsRouteOptions['unitTypeLoader'],
    muxDriverRegistry: { resolve: vi.fn(), has: vi.fn(() => true), register: vi.fn() } as unknown as UnitsRouteOptions['muxDriverRegistry'],
  };
  return { opts: routeOpts, currentTask: () => currentTask };
}

describe('POST /api/units/:id/follow-up — a host that refuses the operation (unsupported_os)', () => {
  it('answers 501 { error, code: unsupported_os }, not a 400', async () => {
    const { opts } = makeOpts(makeTask({ status: 'review' }), makeUnit(), { gateAllows: true });
    (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mockRejectedValue(new HostProfileError('unsupported_os', 'Resuming a worker is not available on this host.'));
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/units/20/follow-up', payload: { taskId: 1, comment: 'please continue' } });

    expect(res.statusCode).toBe(501);
    expect(res.json()).toEqual({ error: 'Resuming a worker is not available on this host.', code: 'unsupported_os' });
  });
});

describe('POST /api/units/:id/approve-plan — untrusted-input execution gate (Issue #328 sixth-round review)', () => {
  it('rejection with feedback, blocked by the gate: 409s and leaves task.status/currentPhase at phase_review/planning', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: false });
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: false, feedback: 'please redo this part' },
    });

    expect(res.statusCode).toBe(409);
    expect(currentTask().status).toBe('phase_review');
    expect(currentTask().currentPhase).toBe('planning');
    expect(opts.executeTaskUseCase.followUp).not.toHaveBeenCalled();
  });

  it('rejection with feedback, allowed by the gate: moves to running/planning and calls followUp with the feedback', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: true });
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: false, feedback: 'please redo this part' },
    });

    expect(res.statusCode).toBe(200);
    expect(currentTask().status).toBe('running');
    expect(currentTask().currentPhase).toBe('planning');
    expect(opts.executeTaskUseCase.followUp).toHaveBeenCalledWith(
      20, 1, 'please redo this part',
      expect.objectContaining({ expected: { run: runOf(1), statuses: ['phase_review'], planMarkdown: task.planMarkdown } }),
    );
    // 'resume_await_plan_review', not plain 'resume' (Issue #328 seventh-round
    // review symptom A) — see Task.pendingOperation's transition table.
    expect(opts.executeTaskUseCase.enforceExecutionGate).toHaveBeenCalledWith(expect.anything(), 20, expect.objectContaining({ operation: 'resume_await_plan_review' }));
  });

  it('approval, blocked by the gate: 409s and leaves task.status/currentPhase at phase_review/planning, planMarkdown untouched', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning', planMarkdown: 'original plan' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: false });
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: true, feedback: 'one more thing' },
    });

    expect(res.statusCode).toBe(409);
    expect(currentTask().status).toBe('phase_review');
    expect(currentTask().currentPhase).toBe('planning');
    expect(currentTask().planMarkdown).toBe('original plan');
    expect(opts.executeTaskUseCase.resumeStateMachine).not.toHaveBeenCalled();
  });

  it('approval, allowed by the gate: moves to running/implementing and resumes the state machine', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: true });
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: true },
    });

    expect(res.statusCode).toBe(200);
    expect(currentTask().status).toBe('running');
    expect(currentTask().currentPhase).toBe('implementing');
    expect(opts.executeTaskUseCase.resumeStateMachine).toHaveBeenCalledWith(
      20, runOf(1),
      expect.objectContaining({ expected: { run: runOf(1), statuses: ['phase_review'], planMarkdown: task.planMarkdown } }),
    );
    // 'resume_await_plan_review', not plain 'resume' (Issue #328 seventh-round
    // review symptom A) — see Task.pendingOperation's transition table.
    expect(opts.executeTaskUseCase.enforceExecutionGate).toHaveBeenCalledWith(expect.anything(), 20, expect.objectContaining({ operation: 'resume_await_plan_review' }));
  });

  it('full rejection (no feedback) never checks the gate — no worker is resumed either way', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: false });
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: false },
    });

    expect(res.statusCode).toBe(200);
    expect(currentTask().status).toBe('failed');
    expect(opts.executeTaskUseCase.enforceExecutionGate).not.toHaveBeenCalled();
  });

  // Third-party review fix (task/328-input-trust-and-exec-gate follow-up) —
  // resumeStateMachine()/followUp() rejecting AFTER this route already
  // returned 200 used to only logRepo.append() and taskRepo.update(), never
  // emitting on the shared events EventEmitter: other connected clients saw
  // no `task:status` WS event and stayed stuck showing 'phase_review'
  // forever. failResumedOperation now delegates to the shared
  // failAsyncTaskOperation() helper (AppendLog.ts), which emits too.
  it('a resumeStateMachine rejection before it starts returns 500 and leaves the task in phase_review', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: true });
    (opts.executeTaskUseCase.resumeStateMachine as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('tmux window creation failed'));
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: true },
    });

    expect(res.statusCode).toBe(500);
    expect(currentTask().status).toBe('phase_review');
    expect(currentTask().currentPhase).toBe('planning');
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'command', expect.objectContaining({ type: 'approved_operation_failed' }));
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'user_comment', expect.anything());
  });

  it('returns 409 with the thread error code when an approved resume finds the thread archived', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: true });
    (opts.executeTaskUseCase.resumeStateMachine as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      (opts.taskRepo.updateStatus as unknown as (id: number, status: string) => void)(1, 'archived');
      throw new ThreadError('thread_archived', 'Thread 1 is archived; restore the thread first');
    });
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: true },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'Thread 1 is archived; restore the thread first', code: 'thread_archived' });
    expect(currentTask().status).toBe('archived');
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'command', expect.objectContaining({ type: 'approved_operation_failed' }));
  });

  it('a rejection with feedback that fails before it starts returns 500, records the feedback, and leaves the plan in phase_review', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning', planMarkdown: 'original plan' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: true });
    (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('tmux window creation failed'));
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: false, feedback: 'please redo this part' },
    });

    expect(res.statusCode).toBe(500);
    expect(currentTask()).toMatchObject({ status: 'phase_review', currentPhase: 'planning', planMarkdown: 'original plan' });
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
    expect(opts.logRepo.append).toHaveBeenCalledWith(1, 20, 'user_comment', expect.objectContaining({ text: 'please redo this part' }));
  });

  it('returns 404 when the task disappeared before the plan decision could start', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning' });
    const { opts } = makeOpts(task, makeUnit(), { gateAllows: true });
    (opts.executeTaskUseCase.resumeStateMachine as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new TaskNotFoundError());
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: true },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Task not found' });
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
  });

  it('rejection with feedback returns 409 plan_outdated and writes nothing when the plan or run changed while it waited', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: true });
    (opts.executeTaskUseCase.followUp as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new OutdatedStartError(1, "status is 'running'"),
    );
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: false, feedback: 'please redo this part' },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'plan_outdated' });
    expect(currentTask()).toMatchObject({ status: 'phase_review', currentPhase: 'planning' });
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'status_change', expect.objectContaining({ status: 'plan_changes_requested' }));
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
  });

  it('approval returns 409 plan_outdated and writes nothing when the plan or run changed while it waited', async () => {
    const task = makeTask({ status: 'phase_review', currentPhase: 'planning' });
    const { opts, currentTask } = makeOpts(task, makeUnit(), { gateAllows: true });
    (opts.executeTaskUseCase.resumeStateMachine as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new OutdatedStartError(1, 'run 9 was replaced'),
    );
    const app = Fastify();
    await app.register(unitsRoutes, withRunKeys(opts));
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/units/20/approve-plan',
      payload: { taskId: 1, approved: true },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'plan_outdated' });
    expect(currentTask()).toMatchObject({ status: 'phase_review', currentPhase: 'planning' });
    expect(opts.logRepo.append).not.toHaveBeenCalledWith(1, 20, 'status_change', expect.objectContaining({ status: 'plan_approved' }));
    expect(opts.taskRepo.updateStatus).not.toHaveBeenCalledWith(1, 'failed');
  });
});
