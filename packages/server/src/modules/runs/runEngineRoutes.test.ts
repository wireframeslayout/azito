import { describe, it, expect, vi } from 'vitest';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { EventEmitter } from 'events';
import { mapAppError } from '../../app/mapAppError';
import { KeyedMutex } from '../../shared/keyedMutex';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { NO_CONVERSATIONS } from '../agents/testing/noConversations';
import tasksRoutes, { type TasksRouteOptions } from '../tasks/routes';
import unitsRoutes, { type UnitsRouteOptions } from '../units/routes';
import windowsRoutes, { type WindowsRouteOptions } from '../windows/routes';
import { TaskRestoreService } from '../tasks/TaskRestoreService';
import { WindowRespawnService } from '../windows/WindowRespawnService';
import type { Task } from '../tasks/Task';
import type { Unit } from '../units/Unit';
import type { ProjectDetail } from '../projects/Project';
import type { ServerConfig } from '../servers/Server';
import type { Window } from '../windows/Window';
import { RUN_ENGINE_UNSUPPORTED_CODE } from './runEngine';
import { UNGUARDED_FOLDERS } from '../tasks/testing/unguardedFolders';

const PROJECT_ID = 1;
const UNIT_ID = 20;
const SERVER_NAME = 'local-server';

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 1,
    projectId: PROJECT_ID,
    unitId: UNIT_ID,
    serverName: SERVER_NAME,
    title: 'Test task',
    description: null,
    status: 'waiting_input',
    runEngine: 'steps',
    runStarted: true,
    currentPhase: 'implementing',
    selfReviewCount: 0,
    priority: 0,
    tmuxWindow: null,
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

function makeUnit(): Unit {
  return {
    id: UNIT_ID,
    name: 'unit',
    unitType: 'devops',
    systemPrompt: null,
    selfReviewMaxAttempts: 2,
    reviewSubagent: null,
    implementSubagent: null,
    phaseConfig: null,
    workerType: 'claude',
    workerModel: 'opus',
    workerExtraArgs: null,
    workerExecutionMode: 'tmux-pipe',
    workerRuntime: 'tui',
    sleepAfterPush: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

function makeProject(): ProjectDetail {
  return {
    id: PROJECT_ID,
    name: 'Test Project',
    slug: 'test-project',
    description: null,
    repositoryUrl: null,
    defaultBranch: 'main',
    sidekickPrompt: null,
    icon: null,
    color: null,
    defaultUnitId: UNIT_ID,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    repositories: [],
    windows: [],
  };
}

function makeServer(): ServerConfig {
  return {
    name: SERVER_NAME,
    type: 'local',
    host: null,
    agentPort: null,
    agentToken: null,
    agentVersion: null,
    sshHost: null,
    hostProfile: null,
    sshHostFingerprint: null,
    maxChats: null,
    defaultMux: 'tmux',
    muxRuntime: 'system',
    isolationIntent: false,
    isolationVerifiedAt: null,
    isolationReport: null,
    isolationCleanupReport: null,
    createdAt: '2026-01-01T00:00:00Z',
  };
}

function makeWindow(overrides: Partial<Window> = {}): Window {
  return {
    id: 1,
    ownerType: 'task',
    projectId: PROJECT_ID,
    taskId: 1,
    serverName: SERVER_NAME,
    tmuxTarget: 'azito:task-1',
    muxRef: { kind: 'tmux', workspace: 'azito', window: 'task-1' },
    label: 'task-1',
    labelSource: 'auto',
    isPrimary: true,
    windowType: 'agent',
    workerType: 'claude',
    workerModel: null,
    agentSessionId: null,
    launchCommand: null,
    workingDirectory: null,
    paneLayout: null,
    sleeping: false,
    messagingEnabled: false,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function withErrorHandler(): FastifyInstance {
  const app = Fastify();
  app.setErrorHandler((err, _request, reply) => {
    const mapped = mapAppError(err);
    if (mapped) return reply.status(mapped.status).send(mapped.body);
    return reply.status(500).send({ error: (err as Error).message });
  });
  return app;
}

/** A thread gate that lets everything through: these tests are about the run engine. */
const OPEN_GATE = {
  withActive: async <T,>(_threadId: number, work: () => Promise<T> | T): Promise<T> => work(),
  withThreadLock: async <T,>(_threadId: number, work: () => Promise<T> | T): Promise<T> => work(),
  hasActiveChildren: () => false,
};

function makeTaskRepo(task: Task) {
  const continueRun = vi.fn(() => ({ taskId: task.id, runId: 1 }));
  const updateRun = vi.fn();
  const updateStatus = vi.fn();
  const updateCurrentPhase = vi.fn();
  const update = vi.fn();
  const consumePendingApproval = vi.fn(() => false);
  const recordExecutionGateBlock = vi.fn(() => true);
  const preApproveExecution = vi.fn(() => true);
  const taskRepo = {
    findAll: vi.fn(() => [task]),
    findByProject: vi.fn(() => [task]),
    findByUnit: vi.fn(() => [task]),
    findByStatus: vi.fn(() => [task]),
    findAgentSessionIdsByServer: vi.fn(() => new Set<string>()),
    findById: vi.fn((id: number) => (id === task.id ? task : null)),
    create: vi.fn(() => 2),
    update,
    updateRun,
    updateStatus,
    updateCurrentPhase,
    touch: vi.fn(),
    delete: vi.fn(),
    consumePendingApproval,
    recordExecutionGateBlock,
    preApproveExecution,
    countChildren: vi.fn(() => 0),
    countChildrenInGeneration: vi.fn(() => 0),
    clearTmuxWindowIfMatches: vi.fn(() => true),
    stepsHold: vi.fn(() => null),
    batchOwner: vi.fn(() => null),
    holdsBatch: vi.fn(() => false),
    updateStatusIfWindowMatches: vi.fn(() => true),
    currentRun: vi.fn(() => ({ taskId: task.id, runId: 1 })),
    continueRun,
    prepareRun: vi.fn(() => ({ taskId: task.id, runId: 1 })),
    startRun: vi.fn(() => ({ taskId: task.id, runId: 1 })),
    recordSnapshot: vi.fn(() => null),
    approveSnapshot: vi.fn(),
    isReplaced: vi.fn(() => false),
    findForWindow: vi.fn(() => null),
    findByRun: vi.fn(() => task),
  };
  return { taskRepo, continueRun, updateRun, updateStatus, updateCurrentPhase, update, consumePendingApproval, preApproveExecution, recordExecutionGateBlock };
}

function makeCommonSpies() {
  const muxSendKeys = vi.fn(async () => {});
  const muxResolve = vi.fn(() => ({
    sendKeys: muxSendKeys,
    sendKeysToHandle: vi.fn(async () => {}),
    listSessions: vi.fn(async () => []),
    closeWindow: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
    killWindow: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
    checkPaneExists: vi.fn(async () => true),
  }));
  const muxDriverRegistry = {
    resolve: muxResolve,
    availabilityFor: vi.fn(() => ({ available: true as const })),
    supportedKinds: vi.fn(() => ['tmux' as const]),
  };
  const followUp = vi.fn(async () => {});
  const resumeStateMachine = vi.fn(async () => {});
  const execute = vi.fn(async () => {});
  const enforceExecutionGate = vi.fn(() => ({ project: null, projectServer: null }));
  const events = { on: vi.fn(), off: vi.fn(), emit: vi.fn() };
  const executeTaskUseCase = {
    followUp,
    resumeStateMachine,
    execute,
    enforceExecutionGate,
    events,
    stop: vi.fn(),
    stopByTaskId: vi.fn(() => false),
  };
  const logRepo = {
    findByTask: vi.fn(() => []),
    findByRun: vi.fn(() => []),
    findByUnit: vi.fn(() => []),
    append: vi.fn(),
  };
  const respawn = vi.fn(async () => ({ tmuxTarget: 'azito:task-1' }));
  const resumeLegacySession = vi.fn(async () => ({ windowName: 'task-1' }));
  const respawnService = { respawn, resumeLegacySession };
  const windowRepo = {
    findByTaskIds: vi.fn(() => new Map()),
    findByTask: vi.fn(() => []),
    findById: vi.fn((_id: number): Window | undefined => undefined),
    add: vi.fn(() => 100),
    adoptForTask: vi.fn(),
    findAll: vi.fn(() => []),
    findByProject: vi.fn(() => []),
    findAgentSessionIdsByServer: vi.fn(() => new Set<string>()),
    findByServerAndTarget: vi.fn(() => undefined),
    findByServerAndRef: vi.fn(() => undefined),
    findByServer: vi.fn(() => []),
    findByServerAndSession: vi.fn(() => []),
    update: vi.fn(),
    updateAgentSessionIdByWindow: vi.fn(),
    updateClaudeSessionByPane: vi.fn(),
    remove: vi.fn(),
    removeByServerAndTarget: vi.fn(() => 0),
    updatePaneLayout: vi.fn(),
    now: vi.fn(() => '2026-01-01 00:00:00'),
  };
  const unitTypeLoader = {
    get: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases: [] })),
    getOrThrow: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases: [] })),
  };
  const sidekickLoader = { get: vi.fn(() => undefined), list: vi.fn(() => []), findByName: vi.fn(() => null) };
  const resourceGuardCheck = vi.fn(async () => ({ ok: true as const, skipped: null }));
  return {
    muxSendKeys,
    muxResolve,
    muxDriverRegistry,
    followUp,
    resumeStateMachine,
    execute,
    enforceExecutionGate,
    events,
    executeTaskUseCase,
    logRepo,
    respawn,
    resumeLegacySession,
    respawnService,
    windowRepo,
    unitTypeLoader,
    sidekickLoader,
    resourceGuardCheck,
  };
}

interface Harness {
  app: FastifyInstance;
  taskRepo: ReturnType<typeof makeTaskRepo>;
  common: ReturnType<typeof makeCommonSpies>;
  restoreContinueRun: ReturnType<typeof vi.fn>;
}

async function buildTasksApp(task: Task): Promise<Harness> {
  const taskRepo = makeTaskRepo(task);
  const common = makeCommonSpies();
  const restoreContinueRun = vi.fn(() => ({ taskId: task.id, runId: 1 }));
  const taskRestoreService = new TaskRestoreService({
    folders: UNGUARDED_FOLDERS,
    taskRepo: { continueRun: restoreContinueRun, currentRun: () => ({ taskId: task.id, runId: 1 }), findById: () => task, isReplaced: () => false },
    threadGate: OPEN_GATE,
    threadConversations: { adoptLoose: () => 0 },
  } as never);
  const app = withErrorHandler();
  await app.register(tasksRoutes, {
    taskTempFiles: new TaskTempFiles('/tmp', 'linux'),
    taskRepo: taskRepo.taskRepo as unknown as TasksRouteOptions['taskRepo'],
    muxDriverRegistry: common.muxDriverRegistry as unknown as TasksRouteOptions['muxDriverRegistry'],
    projectRepo: { findById: () => makeProject() } as unknown as TasksRouteOptions['projectRepo'],
    projectServerRepo: {
      find: () => null,
      findByProject: () => [{
        projectId: PROJECT_ID, serverName: SERVER_NAME, workingDirectory: null, branch: 'main',
        tmuxSession: 'azito', inputPolicy: 'manual-approval', distributeCode: false, distributionRepositoryId: null,
      }],
    } as unknown as TasksRouteOptions['projectServerRepo'],
    logRepo: common.logRepo as unknown as TasksRouteOptions['logRepo'],
    executeTaskUseCase: common.executeTaskUseCase as unknown as TasksRouteOptions['executeTaskUseCase'],
    unitRepo: { findById: () => makeUnit() } as unknown as TasksRouteOptions['unitRepo'],
    serverRepo: { findByName: () => makeServer() } as unknown as TasksRouteOptions['serverRepo'],
    worktreeServiceFactory: { create: vi.fn() } as unknown as TasksRouteOptions['worktreeServiceFactory'],
    transportFactory: { getTransport: vi.fn(() => ({})), hostProfileFor: () => null } as unknown as TasksRouteOptions['transportFactory'],
    windowRepo: common.windowRepo as unknown as TasksRouteOptions['windowRepo'],
    respawnService: common.respawnService as unknown as TasksRouteOptions['respawnService'],
    taskRestoreService,
    threadGate: OPEN_GATE,
    threadConversations: { adoptLoose: () => 0 },
    unitTypeLoader: common.unitTypeLoader as unknown as TasksRouteOptions['unitTypeLoader'],
    sidekickLoader: common.sidekickLoader as unknown as TasksRouteOptions['sidekickLoader'],
    projectSecretRepo: { findByProject: vi.fn(() => []) } as unknown as TasksRouteOptions['projectSecretRepo'],
    auditLogService: { record: vi.fn() } as unknown as TasksRouteOptions['auditLogService'],
    originationService: { create: vi.fn(() => 1) } as unknown as TasksRouteOptions['originationService'],
    taskTokenRepo: {
      issue: vi.fn(), verify: vi.fn(() => false), revokeAllForTask: vi.fn(() => 0),
      issueNextGeneration: vi.fn(), getActiveGeneration: vi.fn(() => null),
    } as unknown as TasksRouteOptions['taskTokenRepo'],
    destroyPrimaryTaskWindow: vi.fn(async () => ({ success: true, alreadyGone: false, result: { code: 0, stdout: '', stderr: '' } })),
    scopedAuthEnabled: true,
  } as unknown as TasksRouteOptions);
  await app.ready();
  return { app, taskRepo, common, restoreContinueRun };
}

async function buildUnitsApp(task: Task): Promise<Harness> {
  const taskRepo = makeTaskRepo(task);
  const common = makeCommonSpies();
  const restoreContinueRun = vi.fn();
  const app = withErrorHandler();
  await app.register(unitsRoutes, {
    unitRepo: { findAll: () => [makeUnit()], findById: (id: number) => (id === UNIT_ID ? makeUnit() : null), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    taskRepo: taskRepo.taskRepo,
    logRepo: common.logRepo,
    executeTaskUseCase: common.executeTaskUseCase,
    projectRepo: { findById: () => makeProject() },
    projectServerRepo: { find: () => null },
    serverRepo: { findByName: () => makeServer() },
    sidekickLoader: common.sidekickLoader,
    unitTypeLoader: common.unitTypeLoader,
    muxDriverRegistry: common.muxDriverRegistry,
  } as unknown as UnitsRouteOptions);
  await app.ready();
  return { app, taskRepo, common, restoreContinueRun };
}

async function buildWindowsApp(task: Task): Promise<Harness> {
  const taskRepo = makeTaskRepo(task);
  const common = makeCommonSpies();
  const restoreContinueRun = vi.fn();
  const window = makeWindow();
  common.windowRepo.findById = vi.fn((id: number) => (id === window.id ? window : undefined));
  const server = makeServer();
  const respawnService = new WindowRespawnService(
    common.windowRepo as never,
    common.muxDriverRegistry as never,
    { conversations: NO_CONVERSATIONS, create: vi.fn() } as never,
    taskRepo.taskRepo as never,
    { findById: () => makeUnit() } as never,
    {} as never,
    { find: () => null } as never,
    { findById: () => makeProject() } as never,
    { hostProfileFor: () => null, getTransport: vi.fn() } as never,
    common.logRepo as never,
    common.unitTypeLoader as never,
    common.sidekickLoader as never,
    { findByName: () => server } as never,
    { findByProject: () => [] } as never,
    new EventEmitter(),
    {} as never,
    new KeyedMutex(),
    true,
    () => ({}),
    '',
    { check: vi.fn() } as never,
    { check: vi.fn() } as never,
    OPEN_GATE as never, UNGUARDED_FOLDERS,
  );
  const app = withErrorHandler();
  await app.register(windowsRoutes, {
    harnessPrefix: '',
    windowRepo: common.windowRepo,
    projectRepo: { findById: () => makeProject() },
    taskRepo: taskRepo.taskRepo,
    tmux: {} as never,
    muxDriverRegistry: common.muxDriverRegistry,
    serverRepo: { findByName: () => server },
    transportFactory: { hostProfileFor: () => null },
    resourceGuard: { check: common.resourceGuardCheck },
    respawnService,
    sleepService: { canSleep: vi.fn(() => false), sleep: vi.fn() },
    sessionStrategyFactory: { conversations: NO_CONVERSATIONS, create: vi.fn() },
    sessionCaptureService: {},
    supervisorRegistry: {},
    windowActivityStatusService: {},
    uiToken: '',
    buildSecondaryWindowEnv: () => ({}),
    serverIsolationMutex: new KeyedMutex(),
  } as unknown as WindowsRouteOptions);
  await app.ready();
  return { app, taskRepo, common, restoreContinueRun };
}

interface EntryCase {
  name: string;
  build: () => Promise<{
    app: FastifyInstance;
    request: InjectOptions;
    untouched: Array<[string, ReturnType<typeof vi.fn>]>;
  }>;
}

const cases: EntryCase[] = [
  {
    name: 'POST /api/tasks/:id/answer',
    async build() {
      const h = await buildTasksApp(makeTask({ status: 'waiting_input' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/tasks/1/answer', payload: { answers: [{ index: 0, value: 'Option A' }] } },
        untouched: [
          ['taskRepo.continueRun', h.taskRepo.continueRun],
          ['taskRepo.updateRun', h.taskRepo.updateRun],
          ['executeTaskUseCase.followUp', h.common.followUp],
          ['executeTaskUseCase.enforceExecutionGate', h.common.enforceExecutionGate],
          ['logRepo.append', h.common.logRepo.append],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
        ],
      };
    },
  },
  {
    name: 'POST /api/tasks/:id/approve-execution (approved)',
    async build() {
      const h = await buildTasksApp(makeTask({ status: 'pending_approval', inputTrust: 'untrusted', pendingOperation: 'execute' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/tasks/1/approve-execution', payload: { approved: true, fingerprint: 'fp' } },
        untouched: [
          ['taskRepo.continueRun', h.taskRepo.continueRun],
          ['taskRepo.updateRun', h.taskRepo.updateRun],
          ['taskRepo.updateStatus', h.taskRepo.updateStatus],
          ['taskRepo.update', h.taskRepo.update],
          ['taskRepo.consumePendingApproval', h.taskRepo.consumePendingApproval],
          ['taskRepo.preApproveExecution', h.taskRepo.preApproveExecution],
          ['executeTaskUseCase.followUp', h.common.followUp],
          ['executeTaskUseCase.resumeStateMachine', h.common.resumeStateMachine],
          ['executeTaskUseCase.execute', h.common.execute],
          ['respawnService.respawn', h.common.respawn],
          ['logRepo.append', h.common.logRepo.append],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
        ],
      };
    },
  },
  {
    name: 'POST /api/tasks/:id/approve-execution (denied)',
    async build() {
      const h = await buildTasksApp(makeTask({ status: 'pending_approval', inputTrust: 'untrusted', pendingOperation: 'execute' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/tasks/1/approve-execution', payload: { approved: false } },
        untouched: [
          ['taskRepo.continueRun', h.taskRepo.continueRun],
          ['taskRepo.updateRun', h.taskRepo.updateRun],
          ['taskRepo.updateStatus', h.taskRepo.updateStatus],
          ['taskRepo.update', h.taskRepo.update],
          ['taskRepo.consumePendingApproval', h.taskRepo.consumePendingApproval],
          ['executeTaskUseCase.followUp', h.common.followUp],
          ['executeTaskUseCase.resumeStateMachine', h.common.resumeStateMachine],
          ['logRepo.append', h.common.logRepo.append],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
        ],
      };
    },
  },
  {
    name: 'POST /api/tasks/:id/recover-session',
    async build() {
      const h = await buildTasksApp(makeTask({ status: 'running' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/tasks/1/recover-session' },
        untouched: [
          ['windowRepo.findByTask', h.common.windowRepo.findByTask],
          ['respawnService.respawn', h.common.respawn],
          ['respawnService.resumeLegacySession', h.common.resumeLegacySession],
          ['taskRepo.continueRun', h.taskRepo.continueRun],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
        ],
      };
    },
  },
  {
    name: 'POST /api/tasks/:id/restore',
    async build() {
      const h = await buildTasksApp(makeTask({ status: 'archived' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/tasks/1/restore' },
        untouched: [
          ['taskRestoreService taskRepo.continueRun', h.restoreContinueRun],
          ['taskRepo.updateStatus', h.taskRepo.updateStatus],
          ['logRepo.append', h.common.logRepo.append],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
        ],
      };
    },
  },
  {
    name: 'POST /api/units/:id/execute',
    async build() {
      const h = await buildUnitsApp(makeTask({ status: 'running' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/units/20/execute', payload: { taskId: 1 } },
        untouched: [
          ['executeTaskUseCase.execute', h.common.execute],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
          ['taskRepo.continueRun', h.taskRepo.continueRun],
          ['taskRepo.updateRun', h.taskRepo.updateRun],
          ['logRepo.append', h.common.logRepo.append],
        ],
      };
    },
  },
  {
    name: 'POST /api/units/:id/follow-up',
    async build() {
      const h = await buildUnitsApp(makeTask({ status: 'review' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/units/20/follow-up', payload: { taskId: 1, comment: 'go on' } },
        untouched: [
          ['unitTypeLoader.get', h.common.unitTypeLoader.get],
          ['executeTaskUseCase.followUp', h.common.followUp],
          ['taskRepo.continueRun', h.taskRepo.continueRun],
          ['logRepo.append', h.common.logRepo.append],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
        ],
      };
    },
  },
  {
    name: 'POST /api/units/:id/approve-plan (approved)',
    async build() {
      const h = await buildUnitsApp(makeTask({ status: 'phase_review' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/units/20/approve-plan', payload: { taskId: 1, approved: true, feedback: 'more' } },
        untouched: [
          ['taskRepo.continueRun', h.taskRepo.continueRun],
          ['taskRepo.updateRun', h.taskRepo.updateRun],
          ['taskRepo.updateStatus', h.taskRepo.updateStatus],
          ['taskRepo.updateCurrentPhase', h.taskRepo.updateCurrentPhase],
          ['executeTaskUseCase.enforceExecutionGate', h.common.enforceExecutionGate],
          ['executeTaskUseCase.resumeStateMachine', h.common.resumeStateMachine],
          ['logRepo.append', h.common.logRepo.append],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
        ],
      };
    },
  },
  {
    name: 'POST /api/units/:id/approve-plan (rejected with feedback)',
    async build() {
      const h = await buildUnitsApp(makeTask({ status: 'phase_review' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/units/20/approve-plan', payload: { taskId: 1, approved: false, feedback: 'change' } },
        untouched: [
          ['taskRepo.continueRun', h.taskRepo.continueRun],
          ['taskRepo.updateRun', h.taskRepo.updateRun],
          ['taskRepo.updateStatus', h.taskRepo.updateStatus],
          ['taskRepo.updateCurrentPhase', h.taskRepo.updateCurrentPhase],
          ['executeTaskUseCase.enforceExecutionGate', h.common.enforceExecutionGate],
          ['executeTaskUseCase.followUp', h.common.followUp],
          ['logRepo.append', h.common.logRepo.append],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
        ],
      };
    },
  },
  {
    name: 'POST /api/windows/:id/respawn',
    async build() {
      const h = await buildWindowsApp(makeTask({ status: 'running' }));
      return {
        app: h.app,
        request: { method: 'POST', url: '/api/windows/1/respawn', payload: { force: true } },
        untouched: [
          ['resourceGuard.check', h.common.resourceGuardCheck],
          ['taskRepo.continueRun', h.taskRepo.continueRun],
          ['windowRepo.update', h.common.windowRepo.update],
          ['muxDriverRegistry.resolve', h.common.muxResolve],
          ['mux sendKeys', h.common.muxSendKeys],
        ],
      };
    },
  },
];

describe('legacy entry points refuse a steps run over HTTP, leaving nothing written or sent', () => {
  it.each(cases.map((entry) => [entry.name, entry] as const))('%s', async (_name, entry) => {
    const { app, request, untouched } = await entry.build();
    try {
      const res = await app.inject(request);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: RUN_ENGINE_UNSUPPORTED_CODE, error: expect.any(String) });
      for (const [label, spy] of untouched) expect(spy, label).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

describe('task responses omit the execution-system fields', () => {
  it('leaves runEngine and runStarted out of the list and the detail', async () => {
    const task = makeTask({ status: 'waiting_input' });
    const h = await buildTasksApp(task);
    try {
      const list = await h.app.inject({ url: '/api/tasks' });
      const detail = await h.app.inject({ url: '/api/tasks/1' });
      expect(list.statusCode).toBe(200);
      expect(detail.statusCode).toBe(200);
      const listBody = list.json() as Array<Record<string, unknown>>;
      const detailBody = detail.json() as Record<string, unknown>;
      expect(listBody[0]).not.toHaveProperty('runEngine');
      expect(listBody[0]).not.toHaveProperty('runStarted');
      expect(detailBody).not.toHaveProperty('runEngine');
      expect(detailBody).not.toHaveProperty('runStarted');
    } finally {
      await h.app.close();
    }
  });
});
