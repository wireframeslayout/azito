import { describe, it, expect, vi, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { EventEmitter } from 'events';
import { applyMigrations } from '../../shared/db/Database';
import { KeyedMutex } from '../../shared/keyedMutex';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteExecutionLogRepository } from '../tasks/SqliteExecutionLogRepository';
import { SqliteAgentTurnRepository } from '../tasks/turns/SqliteAgentTurnRepository';
import { NO_CONVERSATIONS } from '../agents/testing/noConversations';
import { RecoverStuckTasksUseCase } from '../tasks/recovery/RecoverStuckTasksUseCase';
import { ExecuteTaskUseCase } from '../tasks/execution/ExecuteTaskUseCase';
import { ExecutionGatePendingApprovalError } from '../tasks/execution/ExecutionGate';
import { denyPendingApproval } from '../tasks/execution/ExecutionApprovalDecision';
import { TaskRestoreService } from '../tasks/TaskRestoreService';
import { WindowRespawnService } from '../windows/WindowRespawnService';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import tasksRoutes, { type TasksRouteOptions } from '../tasks/routes';
import { mapAppError } from '../../app/mapAppError';
import { SqliteRunRepository } from './SqliteRunRepository';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ThreadGate } from '../threads/ThreadGate';
import { RunEngineUnsupportedError } from './runEngine';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { TaskPaneEnvironmentService } from '../tasks/execution/TaskPaneEnvironmentService';
import { destroyPrimaryTaskWindow, destroyPrimaryTaskWindowsForSessionKill } from '../tasks/execution/TaskWindowDestruction';
import { parseTaskTokenHeader } from '../../shared/auth/taskTokenFormat';
import type { Task } from '../tasks/Task';
import type { Unit } from '../units/Unit';
import type { ServerConfig } from '../servers/Server';
import type { ProjectDetail } from '../projects/Project';
import { UNGUARDED_FOLDERS } from '../tasks/testing/unguardedFolders';

vi.mock('../git/ensureGitIdentity', () => ({ ensureGitIdentity: vi.fn(async () => ({ action: 'already_set' })) }));
vi.mock('../agents/claude/prepareClaudeLaunch', () => ({ prepareClaudeLaunch: vi.fn(async () => {}) }));
vi.mock('../git/providers/cliToken', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../git/providers/cliToken')>();
  return { ...actual, getCliToken: vi.fn(async () => null) };
});

const PROJECT_ID = 1;
const UNIT_ID = 10;
const SERVER_NAME = 'local-server';

const WORKING_STATUSES = ['running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval'] as const;

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 1,
    projectId: PROJECT_ID,
    unitId: UNIT_ID,
    serverName: SERVER_NAME,
    title: 'Test task',
    description: null,
    status: 'open',
    runEngine: 'legacy',
    runStarted: false,
    currentPhase: null,
    selfReviewCount: 0,
    priority: 0,
    tmuxWindow: null,
    selfReviewMaxAttempts: null,
    requirePlanApproval: false,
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

function makeUnit(overrides: Partial<Unit> = {}): Unit {
  return {
    id: UNIT_ID,
    name: 'claude-default',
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
    ...overrides,
  };
}

function makeServer(overrides: Partial<ServerConfig> = {}): ServerConfig {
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
    ...overrides,
  };
}

function makeProject(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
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
    ...overrides,
  };
}

const openDatabases: Database.Database[] = [];

function setup() {
  const db = new Database(':memory:');
  openDatabases.push(db);
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (id, name) VALUES (?, 'p')").run(PROJECT_ID);
  db.prepare("INSERT INTO units (id, name, worker_type, worker_model) VALUES (?, 'unit', 'claude', 'opus')").run(UNIT_ID);
  db.prepare("INSERT INTO servers (name, type) VALUES (?, 'local')").run(SERVER_NAME);
  const taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  const logRepo = new SqliteExecutionLogRepository(db);
  const turnRepo = new SqliteAgentTurnRepository(db);
  const runRepo = new SqliteRunRepository(db);
  return { db, taskRepo, logRepo, turnRepo, runRepo };
}

type Ctx = ReturnType<typeof setup>;

afterEach(() => {
  while (openDatabases.length > 0) openDatabases.pop()!.close();
});

function threadGateOf(ctx: { db: Database.Database }): ThreadGate {
  return new ThreadGate(new SqliteThreadRepository(ctx.db), new KeyedMutex());
}

function snapshot(db: Database.Database) {
  return {
    runs: db.prepare('SELECT * FROM runs ORDER BY id').all(),
    executionLog: db.prepare('SELECT * FROM execution_log ORDER BY id').all(),
    agentTurns: db.prepare('SELECT * FROM agent_turns ORDER BY id').all(),
    windows: db.prepare('SELECT * FROM windows ORDER BY id').all(),
    tasks: db.prepare('SELECT * FROM tasks ORDER BY id').all(),
  };
}

/** Every row of `runs` and every record tied to this run, as they are right now. */
function recordsOfRun(db: Database.Database, runId: number): Record<string, unknown> {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
  const records: Record<string, unknown> = { runs: db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) };
  for (const { name } of tables) {
    if (name === 'runs') continue;
    const columns = db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all() as Array<{ name: string }>;
    if (columns.some((column) => column.name === 'run_id')) {
      records[name] = db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}" WHERE run_id = ? ORDER BY rowid`).all(runId);
    }
  }
  return records;
}

function runsForTask(db: Database.Database, taskId: number): Array<Record<string, unknown>> {
  return db.prepare('SELECT * FROM runs WHERE task_id = ? ORDER BY number').all(taskId) as Array<Record<string, unknown>>;
}

function createTask(ctx: Ctx, overrides: Partial<Pick<Task, 'serverName' | 'workingDirectory' | 'inputTrust' | 'title' | 'description' | 'unitId'>> = {}): number {
  const taskId = ctx.taskRepo.create({ ...makeTask(overrides), projectId: PROJECT_ID, unitId: UNIT_ID, serverName: overrides.serverName === undefined ? SERVER_NAME : overrides.serverName });
  ctx.db.prepare(
    "INSERT INTO windows (owner_type, task_id, server_name, tmux_target, label, is_primary, window_type) VALUES ('task', ?, ?, ?, 'task', 1, 'agent')",
  ).run(taskId, SERVER_NAME, `azito:task-${taskId}`);
  return taskId;
}

/** A task whose second run is a finished steps run (the first run is an ended legacy run). */
function finishSteps(ctx: Ctx, overrides: Parameters<typeof createTask>[1] = {}) {
  const taskId = createTask(ctx, overrides);
  const legacy = ctx.taskRepo.startRun(taskId, place());
  ctx.taskRepo.updateRun(legacy, { status: 'review' });
  const steps = ctx.taskRepo.prepareRun(taskId);
  ctx.taskRepo.startRun(taskId, place());
  ctx.taskRepo.updateRun(steps, { status: 'review' });
  ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(steps.runId);
  ctx.logRepo.append(steps, UNIT_ID, 'command', { type: 'steps_recorded' });
  ctx.turnRepo.create({ run: steps, unitId: UNIT_ID, kind: 'phase', phase: 'implementing', nonce: 'steps' });
  ctx.db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', '{}', 'steps-fp')").run(steps.runId);
  return { taskId, legacy, steps };
}

/** A task whose only run is a working steps run. */
function workingSteps(ctx: Ctx, overrides: Parameters<typeof createTask>[1] = {}) {
  const taskId = createTask(ctx, overrides);
  const run = ctx.taskRepo.startRun(taskId, place());
  ctx.taskRepo.updateRun(run, { status: 'in_progress', tmuxWindow: 'task-1' });
  ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);
  ctx.logRepo.append(run, UNIT_ID, 'command', { type: 'steps_working' });
  ctx.turnRepo.create({ run, unitId: UNIT_ID, kind: 'phase', phase: 'implementing', nonce: 'working' });
  return { taskId, run };
}

function place() {
  return { unitId: UNIT_ID, serverName: SERVER_NAME };
}

function buildRecovery(ctx: Ctx, overrides: { muxError?: Error; driver?: unknown; phases?: unknown[] } = {}) {
  const phases = overrides.phases ?? [];
  const muxDriverRegistry = {
    resolve: vi.fn(() => {
      if (overrides.driver) return overrides.driver;
      throw overrides.muxError ?? new Error('mux must not be touched');
    }),
    availabilityFor: vi.fn(() => ({ available: true })),
    supportedKinds: vi.fn(() => ['tmux' as const]),
  };
  const resumeStateMachine = vi.fn(async () => {});
  const executeTaskUseCase = { events: new EventEmitter(),
    getRunning: vi.fn(() => ({})),
    resumeStateMachine,
    isPushCompleted: vi.fn(async () => false),
  };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const unitTypeLoader = {
    get: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases })),
    getOrThrow: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases })),
  };
  const useCase = new RecoverStuckTasksUseCase(
    ctx.taskRepo,
    { findById: () => makeUnit() } as never,
    { findByName: () => makeServer() } as never,
    { findById: () => makeProject() } as never,
    { find: () => null, findByProject: () => [] } as never,
    ctx.logRepo,
    muxDriverRegistry as never,
    executeTaskUseCase as never,
    ctx.turnRepo,
    logger,
    unitTypeLoader as never,
    { findByTask: () => [] } as never,
    new TaskTempFiles('/tmp', 'linux'),
  );
  return { useCase, muxDriverRegistry, resumeStateMachine, logger };
}

interface ExecuteUseCaseOptions {
  projectServer?: Partial<{
    workingDirectory: string | null;
    inputPolicy: 'allow' | 'manual-approval' | 'deny';
  }>;
  projectServers?: Array<{
    projectId: number;
    serverName: string;
    workingDirectory: string | null;
    branch: string;
    tmuxSession: string;
    inputPolicy: 'allow' | 'manual-approval' | 'deny';
    distributeCode: boolean;
    distributionRepositoryId: string | null;
  }>;
  resourceCheck?: () => Promise<{
    ok: boolean;
    reasons: string[];
    memAvailablePercent: number | null;
    loadPerCore: number | null;
    memAvailablePercentMin: number;
    loadPerCoreMax: number;
    skipped: null;
  }>;
  fileOps?: Record<string, unknown>;
}

function buildExecuteUseCase(ctx: Ctx, options: ExecuteUseCaseOptions = {}) {
  const tmux = {
    kind: 'tmux' as const,
    caps: { changeEvents: true, agentState: false, independentClients: true, copyMode: true },
    listSessions: vi.fn(async () => []),
    createSession: vi.fn(async () => {}),
    createWindow: vi.fn(async () => ({ result: { stdout: '', stderr: '', code: 0 }, windowName: 'w1' })),
    listWorkspaces: vi.fn(async () => []),
    prepareWorkspace: vi.fn(async () => undefined),
    openWindow: vi.fn(async (_srv: unknown, ws: string) => ({
      ref: { kind: 'tmux' as const, workspace: ws, window: 'w1' },
      result: { stdout: '', stderr: '', code: 0 },
    })),
    resolvePaneId: vi.fn(async () => '%0'),
    resolvePane: vi.fn(async () => {
      throw new Error('pane gone');
    }),
    killPane: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
    closeWindow: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
    closePane: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
    sendKeysToHandle: vi.fn(async () => {}),
    paneCommandByHandle: vi.fn(async () => 'claude'),
    checkPaneExists: vi.fn(async () => true),
    windowExists: vi.fn(async () => true),
    listPanesByRef: vi.fn(async () => []),
    uiTokenEnvForServer: vi.fn(() => ({})),
    execCommand: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
    captureScreen: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
    refFromPaneHandle: vi.fn(async () => null),
    startOutputStream: vi.fn(async () => {}),
    stopOutputStream: vi.fn(async () => {}),
    probePane: vi.fn(async () => ({ alive: true, verified: true })),
    resolveRef: vi.fn(async () => null),
  };
  const unit = makeUnit();
  const server = makeServer();
  const baseProjectServer = {
    projectId: PROJECT_ID,
    serverName: SERVER_NAME,
    workingDirectory: null,
    branch: 'main',
    tmuxSession: 'azito',
    inputPolicy: 'manual-approval' as const,
    distributeCode: false,
    distributionRepositoryId: null,
  };
  const projectServer = { ...baseProjectServer, ...(options.projectServer ?? {}) };
  const projectServers = options.projectServers ?? [projectServer];
  const windowRepo = {
    add: vi.fn(() => 1),
    findById: vi.fn(),
    findByProject: vi.fn(() => []),
    findByTask: vi.fn(() => []),
    update: vi.fn(),
    updateAgentSessionIdByWindow: vi.fn(),
    remove: vi.fn(),
    removeByServerAndTarget: vi.fn(() => 0),
    updatePaneLayout: vi.fn(),
  };
  const paneEnvService = {
    buildEnvForNewWindow: vi.fn(() => ({ env: {}, tokenId: 101 })),
    revokeGeneration: vi.fn(),
    revokeForDestroyedWindow: vi.fn(),
  };
  const useCase = new ExecuteTaskUseCase(
    ctx.taskRepo,
    { findById: (id: number) => (id === UNIT_ID ? unit : null) } as never,
    { findByName: (name: string) => (name === SERVER_NAME ? server : null) } as never,
    { findById: () => makeProject(), findRepositoryById: () => null, findRepositoryCredentialsByIds: () => [] } as never,
    { find: () => projectServers[0] ?? null, findByProject: () => projectServers, findByProjects: () => new Map(), findByServer: () => [] } as never,
    { list: () => [], findByName: () => null, findDefaultForPhase: () => { throw new Error('unused'); }, invalidateCache: () => {} } as never,
    ctx.logRepo,
    { create: vi.fn() } as never,
    { findPullRequestByBranch: vi.fn(async () => null) } as never,
    {
      taskTempServer: vi.fn(async () => ({ type: 'local' as const })),
      getFileOps: vi.fn(() => options.fileOps ?? {}),
      hostProfileFor: vi.fn(() => null),
      getTransport: vi.fn(() => ({
        exec: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })),
        run: vi.fn(async () => ({ exitCode: 128, signal: null, stdout: '', stderr: 'fatal: not a git repository' })),
      })),
    } as never,
    {} as never,
    { generateSlug: vi.fn(async () => 'slug') } as never,
    {} as never,
    windowRepo as never,
    { conversations: NO_CONVERSATIONS, create: vi.fn(() => ({ supportsSession: false })) } as never,
    { sync: vi.fn(async () => {}) } as never,
    ctx.turnRepo,
    { emitSignal: vi.fn(), subscribe: vi.fn(() => () => {}) } as never,
    { isConnected: vi.fn(() => false), isBoundConnected: vi.fn(() => false), sendCommand: vi.fn(async () => {}), clearExitMarker: vi.fn(), issueLaunch: vi.fn(() => undefined) } as never,
    {
      get: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases: [] })),
      getOrThrow: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases: [] })),
    } as never,
    {
      check: vi.fn(options.resourceCheck ?? (async () => ({
        ok: true, reasons: [], memAvailablePercent: null, loadPerCore: null,
        memAvailablePercentMin: 10, loadPerCoreMax: 2, skipped: null,
      }))),
    } as never,
    { findByProject: vi.fn(() => []), findByProjectWithValues: vi.fn(() => []) } as never,
    new EventEmitter(),
    paneEnvService as never,
    new KeyedMutex(),
    true,
    async () => [],
    null,
    null,
    null,
    { resolve: vi.fn(() => tmux), supportedKinds: vi.fn(() => ['tmux' as const]) } as never,
    { wake: vi.fn(async () => ({ tmuxTarget: 'azito:task-1' })), findRunningSession: vi.fn(async () => null) } as never,
    new TaskTempFiles('/tmp', 'linux'),
    '',
    null,
    { claudeConfigDir: null, codexHome: null },
    { check: vi.fn(async () => ({ status: 'resume' as const })) } as never,
    threadGateOf(ctx),
    { assertStays: () => {} },
  );
  return { useCase, tmux, windowRepo, paneEnvService };
}

/** The task routes over the real SQLite repositories, with spies for the window work a refused request must not reach. */
async function buildRoutesApp(ctx: Ctx) {
  const closeWindow = vi.fn(async () => ({ stdout: '', stderr: '', code: 0 }));
  const stopByTaskId = vi.fn(() => false);
  const destroyPrimaryTaskWindow = vi.fn(async () => ({ success: true, alreadyGone: false, result: { stdout: '', stderr: '', code: 0 } }));
  const projectServer = {
    projectId: PROJECT_ID,
    serverName: SERVER_NAME,
    workingDirectory: null,
    branch: 'main',
    tmuxSession: 'azito',
    inputPolicy: 'manual-approval' as const,
    distributeCode: false,
    distributionRepositoryId: null,
  };
  const opts = {
    taskRepo: ctx.taskRepo,
    logRepo: ctx.logRepo,
    projectRepo: { findById: () => makeProject(), findRepositoryById: () => null, findRepositoryCredentialsByIds: () => [] },
    projectServerRepo: { find: () => projectServer, findByProject: () => [projectServer] },
    executeTaskUseCase: {
      stopByTaskId,
      events: new EventEmitter(),
      enforceExecutionGate: vi.fn(),
      followUp: vi.fn(async () => {}),
      execute: vi.fn(),
    },
    unitRepo: { findById: () => makeUnit() },
    serverRepo: { findByName: () => makeServer() },
    transportFactory: { getTransport: vi.fn(() => ({})), hostProfileFor: vi.fn(() => null) },
    muxDriverRegistry: { resolve: vi.fn(() => ({ kind: 'tmux' as const, closeWindow })) },
    windowRepo: { findByTask: vi.fn(() => []), findByTaskIds: vi.fn(() => new Map()) },
    worktreeServiceFactory: {},
    respawnService: {},
    taskRestoreService: {},
    unitTypeLoader: {},
    sidekickLoader: {},
    projectSecretRepo: {},
    auditLogService: {},
    originationService: {},
    taskTokenRepo: {},
    destroyPrimaryTaskWindow,
    scopedAuthEnabled: true,
    taskTempFiles: new TaskTempFiles('/tmp', 'linux'),
    threadGate: threadGateOf(ctx),
    threadArchiveService: { hasOpenConversations: () => false, conversationsReopened: () => {} },
    threadConversations: { adoptLoose: () => 0 },
  } as unknown as TasksRouteOptions;
  const app = Fastify();
  app.setErrorHandler((err, _request, reply) => {
    const mapped = mapAppError(err);
    if (mapped) return reply.status(mapped.status).send(mapped.body);
    return reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
  });
  await app.register(tasksRoutes, opts);
  await app.ready();
  return { app, closeWindow, stopByTaskId, destroyPrimaryTaskWindow };
}

describe('runEngine isolation (real SQLite)', () => {
  it('復旧は steps の実行中のタスクに触らない（起動時・デーモン復帰・定期）', async () => {
    const ctx = setup();
    for (const [index, status] of WORKING_STATUSES.entries()) {
      const taskId = createTask(ctx);
      const run = ctx.taskRepo.startRun(taskId, place());
      ctx.taskRepo.updateRun(run, { status });
      ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);
      ctx.db.prepare("UPDATE tasks SET updated_at = '2026-06-16 00:00:00' WHERE id = ?").run(taskId);
      ctx.logRepo.append(run, UNIT_ID, 'command', { taskId, step: index });
      ctx.turnRepo.create({ run, unitId: UNIT_ID, kind: 'phase', phase: 'implementing', nonce: `n-${index}` });
    }
    const before = snapshot(ctx.db);
    const { useCase, muxDriverRegistry, resumeStateMachine } = buildRecovery(ctx);

    await useCase.run();
    await useCase.runSkippedForDaemon();
    await useCase.runPeriodic({});
    await useCase.runPeriodic({});

    expect(muxDriverRegistry.resolve).not.toHaveBeenCalled();
    expect(resumeStateMachine).not.toHaveBeenCalled();
    expect(snapshot(ctx.db)).toEqual(before);
  });

  it('legacy 終了後に待つ steps の実行へ followUp は書かずに断る', async () => {
    const ctx = setup();
    const taskId = createTask(ctx);
    const legacy = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(legacy, { status: 'review' });
    const waiting = ctx.taskRepo.prepareRun(taskId);
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(waiting.runId);
    ctx.logRepo.append(waiting, UNIT_ID, 'command', { waiting: true });
    ctx.turnRepo.create({ run: waiting, unitId: UNIT_ID, kind: 'phase', phase: 'implementing', nonce: 'waiting' });
    const before = snapshot(ctx.db);
    const { useCase } = buildExecuteUseCase(ctx);

    await expect(useCase.followUp(UNIT_ID, taskId, 'go on')).rejects.toBeInstanceOf(RunEngineUnsupportedError);

    expect(snapshot(ctx.db)).toEqual(before);
    expect(ctx.taskRepo.findById(taskId)).toMatchObject({ runEngine: 'steps', runStarted: false, status: 'review' });
  });

  it('legacy 終了後に待つ steps の実行へ execute は書かずに断る', async () => {
    const ctx = setup();
    const taskId = createTask(ctx);
    const legacy = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(legacy, { status: 'review' });
    const waiting = ctx.taskRepo.prepareRun(taskId);
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(waiting.runId);
    ctx.logRepo.append(waiting, UNIT_ID, 'command', { waiting: true });
    ctx.turnRepo.create({ run: waiting, unitId: UNIT_ID, kind: 'phase', phase: 'implementing', nonce: 'waiting' });
    const before = snapshot(ctx.db);
    const { useCase, tmux } = buildExecuteUseCase(ctx);

    await expect(useCase.execute(UNIT_ID, taskId)).rejects.toBeInstanceOf(RunEngineUnsupportedError);

    expect(tmux.openWindow).not.toHaveBeenCalled();
    expect(snapshot(ctx.db)).toEqual(before);
  });

  it('step の実行が終わった後、execute は新しい legacy の実行を始められる', async () => {
    const ctx = setup();
    const taskId = createTask(ctx);
    const first = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(first, { status: 'review' });
    const second = ctx.taskRepo.prepareRun(taskId);
    ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(second, { status: 'review' });
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(second.runId);
    const { useCase, tmux } = buildExecuteUseCase(ctx);

    const failure = await useCase.execute(UNIT_ID, taskId).then(() => null, (err: unknown) => err);

    expect(failure).toBeInstanceOf(Error);
    expect(tmux.openWindow).toHaveBeenCalled();
    const rows = ctx.db.prepare('SELECT number, status, engine, started_at FROM runs WHERE task_id = ? ORDER BY number').all(taskId) as Array<{
      number: number;
      status: string;
      engine: string;
      started_at: string | null;
    }>;
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ number: 1, engine: 'legacy' });
    expect(rows[1]).toMatchObject({ number: 2, engine: 'steps' });
    expect(rows[2]).toMatchObject({ number: 3, engine: 'legacy' });
    expect(rows[2].started_at).not.toBeNull();
  });

  it('steps の実行が終わった後も followUp は書かずに断る', async () => {
    const ctx = setup();
    const taskId = createTask(ctx);
    const first = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(first, { status: 'review' });
    const second = ctx.taskRepo.prepareRun(taskId);
    ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(second, { status: 'review' });
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(second.runId);
    ctx.logRepo.append(second, UNIT_ID, 'command', { ended: true });
    ctx.turnRepo.create({ run: second, unitId: UNIT_ID, kind: 'phase', phase: 'implementing', nonce: 'ended' });
    const before = snapshot(ctx.db);
    const { useCase } = buildExecuteUseCase(ctx);

    await expect(useCase.followUp(UNIT_ID, taskId, 'go on')).rejects.toBeInstanceOf(RunEngineUnsupportedError);

    expect(snapshot(ctx.db)).toEqual(before);
  });

  it('resumeStateMachine は steps の実行へ書かずに断る', async () => {
    const ctx = setup();
    const taskId = createTask(ctx);
    const run = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(run, { status: 'running' });
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);
    const before = snapshot(ctx.db);
    const { useCase, tmux } = buildExecuteUseCase(ctx);

    await expect(useCase.resumeStateMachine(UNIT_ID, run)).rejects.toBeInstanceOf(RunEngineUnsupportedError);

    expect(tmux.resolvePane).not.toHaveBeenCalled();
    expect(tmux.openWindow).not.toHaveBeenCalled();
    expect(snapshot(ctx.db)).toEqual(before);
  });

  it('steps の実行は engine を保ち、その次の実行は legacy で作られる', async () => {
    const ctx = setup();
    const taskId = createTask(ctx);
    const first = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(first, { status: 'review' });
    const second = ctx.taskRepo.prepareRun(taskId);
    const startedSecond = ctx.taskRepo.startRun(taskId, place());
    expect(startedSecond.runId).toBe(second.runId);
    ctx.taskRepo.updateRun(second, { status: 'review' });
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(second.runId);

    const third = ctx.taskRepo.prepareRun(taskId);

    expect(third.runId).not.toBe(second.runId);
    expect(ctx.runRepo.list(taskId).map((run) => ({ number: run.number, engine: run.engine }))).toEqual([
      { number: 1, engine: 'legacy' },
      { number: 2, engine: 'steps' },
    ]);
    const stored = ctx.db.prepare('SELECT id, engine, started_at FROM runs WHERE task_id = ? ORDER BY number').all(taskId) as Array<{
      id: number;
      engine: string;
      started_at: string | null;
    }>;
    expect(stored[1]).toMatchObject({ id: second.runId, engine: 'steps' });
    expect(stored[1].started_at).not.toBeNull();
    expect(stored[2]).toMatchObject({ id: third.runId, engine: 'legacy', started_at: null });
  });

  it('実行への書き込みは steps を書かずに断り、status を archived にする書き込みだけが例外', () => {
    const ctx = setup();
    const { run } = workingSteps(ctx);
    const snapshotId = Number(ctx.db.prepare(
      "INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', '{}', 'extra')",
    ).run(run.runId).lastInsertRowid);
    const before = recordsOfRun(ctx.db, run.runId);

    const writes: Array<[string, () => unknown]> = [
      ['updateRun status', () => ctx.taskRepo.updateRun(run, { status: 'failed' })],
      ['updateRun selfReviewCount', () => ctx.taskRepo.updateRun(run, { selfReviewCount: 1 })],
      ['updateStatus', () => ctx.taskRepo.updateStatus(run, 'failed')],
      ['updateCurrentPhase', () => ctx.taskRepo.updateCurrentPhase(run, 'implementing')],
      ['touch', () => ctx.taskRepo.touch(run)],
      ['recordExecutionGateBlock', () => ctx.taskRepo.recordExecutionGateBlock(run, { pendingOperation: 'execute', priorStatus: 'review', manifestHash: 'm' })],
      ['preApproveExecution', () => ctx.taskRepo.preApproveExecution(run, 'hash')],
      ['consumePendingApproval', () => ctx.taskRepo.consumePendingApproval(run, { approvalRound: ctx.taskRepo.approvalRound(run), status: 'failed' })],
      ['clearTmuxWindowIfMatches', () => ctx.taskRepo.clearTmuxWindowIfMatches(run, 'task-1')],
      ['updateStatusIfWindowMatches', () => ctx.taskRepo.updateStatusIfWindowMatches(run, 'task-1', 'failed', 101)],
      ['recordSnapshot', () => ctx.runRepo.recordSnapshot(run, { content: '{"changed":true}', fingerprint: 'changed' })],
      ['approveSnapshot', () => ctx.runRepo.approveSnapshot(run, snapshotId)],
    ];
    for (const [name, write] of writes) {
      expect(write, name).toThrow(RunEngineUnsupportedError);
    }
    expect(recordsOfRun(ctx.db, run.runId)).toEqual(before);

    // 唯一の例外: status を archived にする書き込みだけ（しまう・削除はこの変更の範囲の外）。
    const archiveCtx = setup();
    const { run: archiveRun } = workingSteps(archiveCtx);
    expect(() => archiveCtx.taskRepo.updateRun(archiveRun, { status: 'archived' })).not.toThrow();
    expect((archiveCtx.db.prepare('SELECT status FROM runs WHERE id = ?').get(archiveRun.runId) as { status: string }).status).toBe('archived');

    const archiveStatusCtx = setup();
    const { run: archiveStatusRun } = workingSteps(archiveStatusCtx);
    expect(() => archiveStatusCtx.taskRepo.updateStatus(archiveStatusRun, 'archived')).not.toThrow();
    expect((archiveStatusCtx.db.prepare('SELECT status FROM runs WHERE id = ?').get(archiveStatusRun.runId) as { status: string }).status).toBe('archived');

    const archiveDenyCtx = setup();
    const { run: archiveDenyRun } = workingSteps(archiveDenyCtx);
    archiveDenyCtx.db.prepare(
      "UPDATE runs SET status = 'pending_approval', pending_operation = 'execute', pending_operation_prior_status = 'review' WHERE id = ?",
    ).run(archiveDenyRun.runId);
    expect(archiveDenyCtx.taskRepo.consumePendingApproval(archiveDenyRun, { approvalRound: archiveDenyCtx.taskRepo.approvalRound(archiveDenyRun), status: 'archived' })).toBe(true);

    // archived と他の項目を一緒に書くことは、この例外には入らない。
    const mixedCtx = setup();
    const { run: mixedRun } = workingSteps(mixedCtx);
    const mixedBefore = recordsOfRun(mixedCtx.db, mixedRun.runId);
    expect(() => mixedCtx.taskRepo.updateRun(mixedRun, { status: 'archived', selfReviewCount: 1 })).toThrow(RunEngineUnsupportedError);
    expect(recordsOfRun(mixedCtx.db, mixedRun.runId)).toEqual(mixedBefore);
    expect(() => mixedCtx.taskRepo.updateStatusIfWindowMatches(mixedRun, 'task-1', 'archived', 101, { worktreePath: null, worktreeBranch: null }))
      .toThrow(RunEngineUnsupportedError);
    expect(recordsOfRun(mixedCtx.db, mixedRun.runId)).toEqual(mixedBefore);
    const mixedDenyCtx = setup();
    const { run: mixedDenyRun } = workingSteps(mixedDenyCtx);
    mixedDenyCtx.db.prepare(
      "UPDATE runs SET status = 'pending_approval', pending_operation = 'execute', pending_operation_prior_status = 'review' WHERE id = ?",
    ).run(mixedDenyRun.runId);
    const mixedDenyBefore = recordsOfRun(mixedDenyCtx.db, mixedDenyRun.runId);
    expect(() => mixedDenyCtx.taskRepo.consumePendingApproval(mixedDenyRun, { approvalRound: mixedDenyCtx.taskRepo.approvalRound(mixedDenyRun), status: 'archived', executionApprovedFingerprintHash: 'hash' }))
      .toThrow(RunEngineUnsupportedError);
    expect(recordsOfRun(mixedDenyCtx.db, mixedDenyRun.runId)).toEqual(mixedDenyBefore);
  });

  it('steps が終わったあとの execute の失敗は新しい legacy の実行に記録され、steps は変わらない（サーバーが決まらない）', async () => {
    const ctx = setup();
    const { taskId, steps } = finishSteps(ctx, { serverName: null });
    const before = recordsOfRun(ctx.db, steps.runId);
    const { useCase, tmux } = buildExecuteUseCase(ctx, { projectServers: [] });

    const err = await useCase.execute(UNIT_ID, taskId).then(() => null, (e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/Cannot resolve execution server/);
    expect(tmux.openWindow).not.toHaveBeenCalled();
    expect(recordsOfRun(ctx.db, steps.runId)).toEqual(before);
    const runs = runsForTask(ctx.db, taskId);
    expect(runs).toHaveLength(3);
    const created = runs[2];
    expect(created).toMatchObject({ number: 3, engine: 'legacy', started_at: null, status: 'failed' });
    const logs = ctx.logRepo.findByRun({ taskId, runId: Number(created.id) });
    expect(logs.some((log) => log.content.includes('"env_resolution_failed"'))).toBe(true);
  });

  it('steps が終わったあとの execute の失敗は新しい legacy の実行に記録され、steps は変わらない（作業フォルダーが範囲の外）', async () => {
    const ctx = setup();
    const { taskId, steps } = finishSteps(ctx, { workingDirectory: '/outside' });
    const before = recordsOfRun(ctx.db, steps.runId);
    const { useCase, tmux } = buildExecuteUseCase(ctx, {
      projectServer: { workingDirectory: '/allowed' },
      fileOps: { platform: 'linux', realpath: async (value: string) => value },
    });

    const err = await useCase.execute(UNIT_ID, taskId).then(() => null, (e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/Task working directory rejected/);
    expect(tmux.openWindow).not.toHaveBeenCalled();
    expect(recordsOfRun(ctx.db, steps.runId)).toEqual(before);
    const runs = runsForTask(ctx.db, taskId);
    expect(runs).toHaveLength(3);
    const created = runs[2];
    expect(created).toMatchObject({ number: 3, engine: 'legacy', started_at: null, status: 'failed' });
    const logs = ctx.logRepo.findByRun({ taskId, runId: Number(created.id) });
    expect(logs.some((log) => log.content.includes('"working_directory_rejected"'))).toBe(true);
  });

  it('steps が終わったあとの execute の失敗は新しい legacy の実行に記録され、steps は変わらない（資源不足）', async () => {
    const ctx = setup();
    const { taskId, steps } = finishSteps(ctx);
    const before = recordsOfRun(ctx.db, steps.runId);
    const { useCase, tmux } = buildExecuteUseCase(ctx, {
      resourceCheck: async () => ({
        ok: false, reasons: ['memory'], memAvailablePercent: 1, loadPerCore: null,
        memAvailablePercentMin: 10, loadPerCoreMax: 2, skipped: null,
      }),
    });

    const err = await useCase.execute(UNIT_ID, taskId).then(() => null, (e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe('ResourceExhaustedError');
    expect(tmux.openWindow).not.toHaveBeenCalled();
    expect(recordsOfRun(ctx.db, steps.runId)).toEqual(before);
    const runs = runsForTask(ctx.db, taskId);
    expect(runs).toHaveLength(3);
    const created = runs[2];
    expect(created).toMatchObject({ number: 3, engine: 'legacy', started_at: null });
    const logs = ctx.logRepo.findByRun({ taskId, runId: Number(created.id) });
    expect(logs.some((log) => log.content.includes('"resource_guard_blocked"'))).toBe(true);
  });

  it('終わった steps のあとの legacy が承認待ちで却下されたあと、続きの指示・回答・開き直し・復元は断られ、legacy は取り下げられない', async () => {
    const ctx = setup();
    const { taskId, steps } = finishSteps(ctx);
    ctx.db.prepare("UPDATE tasks SET input_trust = 'untrusted' WHERE id = ?").run(taskId);
    const stepsBefore = recordsOfRun(ctx.db, steps.runId);
    const { useCase, tmux } = buildExecuteUseCase(ctx);

    const pendingErr = await useCase.execute(UNIT_ID, taskId).then(() => null, (e: unknown) => e);

    expect(pendingErr).toBeInstanceOf(ExecutionGatePendingApprovalError);
    expect(tmux.openWindow).not.toHaveBeenCalled();
    expect(recordsOfRun(ctx.db, steps.runId)).toEqual(stepsBefore);
    const afterExecute = runsForTask(ctx.db, taskId);
    expect(afterExecute).toHaveLength(3);
    const legacy = afterExecute[2];
    expect(legacy).toMatchObject({
      number: 3, engine: 'legacy', started_at: null, status: 'pending_approval', pending_operation: 'execute',
    });
    const pendingLogs = ctx.logRepo.findByRun({ taskId, runId: Number(legacy.id) });
    expect(pendingLogs.some((log) => log.content.includes('"execution_gate_blocked"'))).toBe(true);
    expect(pendingLogs.some((log) => log.content.includes('"pending_approval"'))).toBe(true);

    const denied = denyPendingApproval(
      {
        taskRepo: ctx.taskRepo,
        logRepo: ctx.logRepo,
        executeTaskUseCase: { events: new EventEmitter() } as never,
        auditLog: { record: vi.fn() } as never,
      },
      ctx.taskRepo.findById(taskId)!,
      UNIT_ID,
      null,
    );
    expect(denied).toEqual({ consumed: true, status: 'failed' });
    expect(runsForTask(ctx.db, taskId)[2]).toMatchObject({ id: legacy.id, status: 'failed', started_at: null, end_reason: null });

    const before = snapshot(ctx.db);
    const legacyBefore = recordsOfRun(ctx.db, Number(legacy.id));

    await expect(useCase.followUp(UNIT_ID, taskId, 'go on')).rejects.toBeInstanceOf(RunEngineUnsupportedError);
    expect(snapshot(ctx.db)).toEqual(before);
    expect(recordsOfRun(ctx.db, Number(legacy.id))).toEqual(legacyBefore);

    // 回答の入口が使う continueRun: 戻り先が steps なので、待っている legacy を取り下げる前に断る。
    expect(() => ctx.taskRepo.continueRun(taskId)).toThrow(RunEngineUnsupportedError);
    expect(snapshot(ctx.db)).toEqual(before);
    const { app } = await buildRoutesApp(ctx);
    const answerRes = await app.inject({
      method: 'POST', url: `/api/tasks/${taskId}/answer`, payload: { answers: [{ index: 0, value: 'yes' }] },
    });
    expect(answerRes.statusCode).toBeGreaterThanOrEqual(400);
    expect(snapshot(ctx.db)).toEqual(before);

    // 開き直し（窓・セッションの再開）と復元も同じ continueRun で断る。
    const respawnService = new WindowRespawnService(
      {} as never, {} as never, {} as never, ctx.taskRepo,
      {} as never, {} as never, {} as never, {} as never,
      { hostProfileFor: () => null } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
      true, () => ({}), '', {} as never, {} as never, threadGateOf(ctx), UNGUARDED_FOLDERS,
    );
    await expect(respawnService.resumeLegacySession(taskId, makeServer())).rejects.toBeInstanceOf(RunEngineUnsupportedError);
    expect(snapshot(ctx.db)).toEqual(before);

    // 復元はアーカイブ済みのタスクだけが対象なので、待っている legacy をアーカイブしてから確かめる。
    ctx.taskRepo.updateStatus({ taskId, runId: Number(legacy.id) }, 'archived');
    const archived = snapshot(ctx.db);
    const legacyArchived = recordsOfRun(ctx.db, Number(legacy.id));
    const restoreService = new TaskRestoreService({ folders: UNGUARDED_FOLDERS, taskRepo: ctx.taskRepo, threadGate: threadGateOf(ctx) } as never);
    await expect(restoreService.restore(ctx.taskRepo.findById(taskId)!, { warn: vi.fn() })).rejects.toBeInstanceOf(RunEngineUnsupportedError);
    expect(snapshot(ctx.db)).toEqual(archived);
    expect(recordsOfRun(ctx.db, Number(legacy.id))).toEqual(legacyArchived);
    expect(recordsOfRun(ctx.db, steps.runId)).toEqual(stepsBefore);
  });

  it('retry と PUT の実行項目は作業中の steps を変えず、PUT の題名とアーカイブは通る', async () => {
    const ctx = setup();
    const { taskId, run } = workingSteps(ctx);
    const stepsBefore = recordsOfRun(ctx.db, run.runId);
    const { app, closeWindow, stopByTaskId, destroyPrimaryTaskWindow } = await buildRoutesApp(ctx);

    const retryRes = await app.inject({ method: 'POST', url: `/api/tasks/${taskId}/retry` });
    expect(retryRes.statusCode).toBe(409);
    expect(retryRes.json()).toMatchObject({ code: 'run_engine_unsupported' });
    expect(closeWindow).not.toHaveBeenCalled();
    expect(destroyPrimaryTaskWindow).not.toHaveBeenCalled();
    expect(stopByTaskId).not.toHaveBeenCalled();
    expect(recordsOfRun(ctx.db, run.runId)).toEqual(stepsBefore);

    const titleRes = await app.inject({
      method: 'PUT', url: `/api/tasks/${taskId}`, payload: { title: 'new title', description: 'new description' },
    });
    expect(titleRes.statusCode).toBe(200);
    expect(ctx.taskRepo.findById(taskId)).toMatchObject({ title: 'new title', description: 'new description' });
    expect(recordsOfRun(ctx.db, run.runId)).toEqual(stepsBefore);

    const rejectedPayloads = [
      { status: 'open' },
      { status: 'failed' },
      { tmux_window: 'task-2' },
      { worktree_path: '/work/.worktrees/other' },
      { worktree_branch: 'other' },
      { pr_url: 'https://example.invalid/pr/1' },
      { changed_files: 'a.ts' },
      { status: 'archived', pr_url: 'https://example.invalid/pr/1' },
    ];
    for (const payload of rejectedPayloads) {
      const before = snapshot(ctx.db);
      const res = await app.inject({ method: 'PUT', url: `/api/tasks/${taskId}`, payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(409);
      expect(res.json()).toMatchObject({ code: 'run_engine_unsupported' });
      expect(snapshot(ctx.db)).toEqual(before);
    }
    expect(recordsOfRun(ctx.db, run.runId)).toEqual(stepsBefore);

    const archiveRes = await app.inject({ method: 'PUT', url: `/api/tasks/${taskId}`, payload: { status: 'archived' } });
    expect(archiveRes.statusCode).toBe(200);
    expect(runsForTask(ctx.db, taskId).find((row) => Number(row.id) === run.runId)).toMatchObject({ status: 'archived' });
  });

  it('execute の入口を確かめたあと startRun の前に未開始の steps ができても横取りしない', async () => {
    const ctx = setup();
    const taskId = createTask(ctx);
    const first = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(first, { status: 'review' });
    const { useCase, tmux, paneEnvService } = buildExecuteUseCase(ctx);
    let stepsRunId: number | null = null;
    let stepsBefore: Record<string, unknown> | null = null;
    const realStart = ctx.taskRepo.startRun.bind(ctx.taskRepo);
    vi.spyOn(ctx.taskRepo, 'startRun').mockImplementation((id: number, placement) => {
      if (stepsRunId === null) {
        const made = ctx.db.prepare(
          "INSERT INTO runs (task_id, number, engine, status) VALUES (?, (SELECT COALESCE(MAX(number), 0) + 1 FROM runs WHERE task_id = ?), 'steps', 'open')",
        ).run(id, id);
        stepsRunId = Number(made.lastInsertRowid);
        stepsBefore = recordsOfRun(ctx.db, stepsRunId);
      }
      return realStart(id, placement);
    });

    const err = await useCase.execute(UNIT_ID, taskId).then(() => null, (e: unknown) => e);

    expect(err).toBeInstanceOf(RunEngineUnsupportedError);
    expect(stepsRunId).not.toBeNull();
    expect(tmux.openWindow).not.toHaveBeenCalled();
    expect(paneEnvService.buildEnvForNewWindow).not.toHaveBeenCalled();
    expect(recordsOfRun(ctx.db, stepsRunId!)).toEqual(stepsBefore);
    expect(runsForTask(ctx.db, taskId)).toHaveLength(2);
    expect(() => ctx.taskRepo.startRun(taskId, place())).toThrow(RunEngineUnsupportedError);
    expect(recordsOfRun(ctx.db, stepsRunId!)).toEqual(stepsBefore);
  });

  it('デーモン復帰の復旧は、保留にしたあと steps に替わった実行に触らない', async () => {
    const ctx = setup();
    const taskId = createTask(ctx);
    const run = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(run, { status: 'in_progress' });
    const { useCase, muxDriverRegistry, resumeStateMachine } = buildRecovery(ctx, {
      muxError: new MuxDriverUnavailableError('tmux', 'daemon_unreachable'),
    });

    await useCase.run();
    expect(useCase.hasPendingForDaemon()).toBe(true);
    expect(muxDriverRegistry.resolve).toHaveBeenCalledTimes(1);

    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);
    const before = snapshot(ctx.db);
    const resolveCalls = muxDriverRegistry.resolve.mock.calls.length;
    await useCase.runSkippedForDaemon();

    expect(muxDriverRegistry.resolve).toHaveBeenCalledTimes(resolveCalls);
    expect(resumeStateMachine).not.toHaveBeenCalled();
    expect(snapshot(ctx.db)).toEqual(before);
  });

  it('execute の入口確認後に steps の実行と窓ができても、古い窓を閉じない', async () => {
    const ctx = setup();
    const taskId = createTask(ctx);
    const first = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(first, { status: 'review', tmuxWindow: 'task-old' });
    let stepsRunId: number | null = null;
    let stepsBefore: Record<string, unknown> | null = null;
    const { useCase, tmux } = buildExecuteUseCase(ctx, {
      resourceCheck: async () => {
        if (stepsRunId === null) {
          const made = ctx.db.prepare(
            "INSERT INTO runs (task_id, number, engine, status, tmux_window, started_at) VALUES (?, 2, 'steps', 'in_progress', 'task-steps', datetime('now'))",
          ).run(taskId);
          stepsRunId = Number(made.lastInsertRowid);
          ctx.db.prepare(
            "INSERT INTO windows (owner_type, task_id, server_name, tmux_target, label, is_primary, window_type, run_id) VALUES ('task', ?, ?, 'azito:task-steps', 'steps', 1, 'agent', ?)",
          ).run(taskId, SERVER_NAME, stepsRunId);
          ctx.logRepo.append({ taskId, runId: stepsRunId }, UNIT_ID, 'command', { type: 'steps_after_check' });
          stepsBefore = recordsOfRun(ctx.db, stepsRunId);
        }
        return {
          ok: true, reasons: [], memAvailablePercent: null, loadPerCore: null,
          memAvailablePercentMin: 10, loadPerCoreMax: 2, skipped: null,
        };
      },
    });

    const err = await useCase.execute(UNIT_ID, taskId).then(() => null, (e: unknown) => e);

    expect(err).toBeInstanceOf(RunEngineUnsupportedError);
    expect(stepsRunId).not.toBeNull();
    expect(tmux.closeWindow).not.toHaveBeenCalled();
    expect(tmux.openWindow).not.toHaveBeenCalled();
    expect(recordsOfRun(ctx.db, stepsRunId!)).toEqual(stepsBefore);
  });

  it('復旧の順番待ちの間に steps に替わったタスクへは、端末に何も送らない（実 SQLite）', async () => {
    const ctx = setup();
    const tasks = [1, 2, 3, 4].map(() => {
      const taskId = createTask(ctx);
      const run = ctx.taskRepo.startRun(taskId, place());
      ctx.taskRepo.updateRun(run, { status: 'in_progress', tmuxWindow: `task-${taskId}` });
      ctx.taskRepo.updateCurrentPhase(run, 'implementing');
      return { taskId, run };
    });
    const gates: Array<() => void> = [];
    let thirdArrived!: () => void;
    const threeStarted = new Promise<void>((resolve) => { thirdArrived = resolve; });
    const driver = {
      kind: 'tmux',
      resolvePane: vi.fn((_server: unknown, ref: { window: string }) => new Promise<string>((resolve) => {
        gates.push(() => resolve(`%${ref.window}`));
        if (gates.length === 3) thirdArrived();
      })),
      probePane: vi.fn(async () => ({ alive: true, verified: true })),
      sendKeysToHandle: vi.fn(async () => {}),
    };
    const { useCase } = buildRecovery(ctx, {
      driver,
      phases: [{ name: 'implementing', label: 'Implementing', tags: ['implementing'], questions: true, testFailed: false, planApproval: false, selfReviewRetry: false, pushVerify: false, skillCommand: 'azt-implement' }],
    });

    const running = useCase.run();
    await threeStarted;
    // All three slots are held by blocked resolvePane calls; the fourth task is still waiting its turn.
    const waiting = tasks[3];
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(waiting.run.runId);
    const waitingBefore = recordsOfRun(ctx.db, waiting.run.runId);
    for (const release of gates) release();
    await running;

    expect(driver.resolvePane).toHaveBeenCalledTimes(3);
    expect(driver.sendKeysToHandle).toHaveBeenCalledTimes(3);
    expect(driver.resolvePane.mock.calls.map(([, ref]) => (ref as { window: string }).window))
      .not.toContain(`task-${waiting.taskId}`);
    expect(recordsOfRun(ctx.db, waiting.run.runId)).toEqual(waitingBefore);
  });

  function insertWindowRow(ctx: Ctx, taskId: number, target: string, runId: number, isPrimary: boolean): number {
    return Number(ctx.db.prepare(
      "INSERT INTO windows (owner_type, task_id, server_name, tmux_target, label, is_primary, window_type, run_id) VALUES ('task', ?, ?, ?, 'window', ?, 'agent', ?)",
    ).run(taskId, SERVER_NAME, target, isPrimary ? 1 : 0, runId).lastInsertRowid);
  }

  function createTaskWithoutWindow(ctx: Ctx): number {
    return ctx.taskRepo.create({ ...makeTask(), projectId: PROJECT_ID, unitId: UNIT_ID, serverName: SERVER_NAME });
  }

  function secretOf(token: string): string {
    const parsed = parseTaskTokenHeader(`Bearer ${token}`);
    if (!parsed) throw new Error(`unexpected token format: ${token}`);
    return parsed.secret;
  }

  function setupLegacyWindowAndSteps(ctx: Ctx) {
    const tokenRepo = new SqliteTaskTokenRepository(ctx.db);
    const taskId = createTaskWithoutWindow(ctx);
    const legacy = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(legacy, { status: 'review', tmuxWindow: 'legacy-win' });
    const legacyToken = tokenRepo.issue(taskId, 1);
    const legacySecret = secretOf(legacyToken.token);
    const steps = ctx.taskRepo.prepareRun(taskId);
    ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(steps, { status: 'in_progress', tmuxWindow: 'steps-win' });
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(steps.runId);
    const stepsToken = tokenRepo.issue(taskId, 2);
    const stepsSecret = secretOf(stepsToken.token);
    ctx.logRepo.append(steps, UNIT_ID, 'command', { type: 'steps_working' });
    ctx.turnRepo.create({ run: steps, unitId: UNIT_ID, kind: 'phase', phase: 'implementing', nonce: 'steps' });
    const legacyWindowId = insertWindowRow(ctx, taskId, 'azito:legacy-win', legacy.runId, true);
    const stepsWindowId = insertWindowRow(ctx, taskId, 'other:steps-win', steps.runId, false);
    return { tokenRepo, taskId, legacy, steps, legacySecret, stepsSecret, legacyWindowId, stepsWindowId };
  }

  function setupLegacyTaskWithWindow(ctx: Ctx) {
    const tokenRepo = new SqliteTaskTokenRepository(ctx.db);
    const taskId = createTaskWithoutWindow(ctx);
    const run = ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(run, { status: 'in_progress', tmuxWindow: 'task-b' });
    const secret = secretOf(tokenRepo.issue(taskId, 1).token);
    const windowId = insertWindowRow(ctx, taskId, 'azito:task-b', run.runId, true);
    return { tokenRepo, taskId, run, secret, windowId };
  }

  it('前の legacy の窓が残る steps のタスクを閉じると、steps はそのままで legacy の窓とトークンだけ片付く（実 SQLite）', async () => {
    const ctx = setup();
    const a = setupLegacyWindowAndSteps(ctx);
    const b = setupLegacyTaskWithWindow(ctx);
    const windowRepo = new SqliteWindowRepository(ctx.db);
    const paneEnvService = new TaskPaneEnvironmentService(
      a.tokenRepo, { findByProjectWithValues: () => [] } as never, '', false, { record: vi.fn() } as never,
    );
    const stepsBefore = recordsOfRun(ctx.db, a.steps.runId);
    const aRunsBefore = runsForTask(ctx.db, a.taskId);
    const bRunsBefore = runsForTask(ctx.db, b.taskId);

    const outcome = await destroyPrimaryTaskWindow(
      a.taskId, 'legacy-win', ctx.taskRepo, paneEnvService, 'window_killed_via_sessions_route',
      async () => ({ stdout: '', stderr: '', code: 0 }),
      () => windowRepo.remove(a.legacyWindowId),
    );

    expect(outcome.success).toBe(true);
    expect(windowRepo.findById(a.legacyWindowId)).toBeUndefined();
    expect(windowRepo.findById(a.stepsWindowId)).toBeDefined();
    expect(runsForTask(ctx.db, a.taskId)).toEqual(aRunsBefore);
    expect(recordsOfRun(ctx.db, a.steps.runId)).toEqual(stepsBefore);
    expect(a.tokenRepo.verify(a.taskId, a.legacySecret)).toBe(false);
    expect(a.tokenRepo.verify(a.taskId, a.stepsSecret)).toBe(true);
    expect(b.tokenRepo.verify(b.taskId, b.secret)).toBe(true);
    expect(windowRepo.findById(b.windowId)).toBeDefined();
    expect(runsForTask(ctx.db, b.taskId)).toEqual(bRunsBefore);
  });

  it('セッションを閉じると、steps のタスク A は steps を残して legacy だけ、タスク B も片付けられる（実 SQLite）', async () => {
    const ctx = setup();
    const a = setupLegacyWindowAndSteps(ctx);
    const b = setupLegacyTaskWithWindow(ctx);
    const windowRepo = new SqliteWindowRepository(ctx.db);
    const paneEnvService = new TaskPaneEnvironmentService(
      a.tokenRepo, { findByProjectWithValues: () => [] } as never, '', false, { record: vi.fn() } as never,
    );
    const stepsBefore = recordsOfRun(ctx.db, a.steps.runId);
    const aRunsBefore = runsForTask(ctx.db, a.taskId);

    const { outcome, handledTargets } = await destroyPrimaryTaskWindowsForSessionKill(
      () => [
        { taskId: a.taskId, windowName: 'legacy-win', target: 'azito:legacy-win', onDestroyed: () => windowRepo.remove(a.legacyWindowId) },
        { taskId: b.taskId, windowName: 'task-b', target: 'azito:task-b', onDestroyed: () => windowRepo.remove(b.windowId) },
      ],
      ctx.taskRepo,
      paneEnvService,
      'window_killed_via_session_delete',
      async () => ({ stdout: '', stderr: '', code: 0 }),
    );

    expect(outcome.success).toBe(true);
    expect(handledTargets).toEqual(new Set(['azito:legacy-win', 'azito:task-b']));
    expect(windowRepo.findById(a.legacyWindowId)).toBeUndefined();
    expect(windowRepo.findById(a.stepsWindowId)).toBeDefined();
    expect(runsForTask(ctx.db, a.taskId)).toEqual(aRunsBefore);
    expect(recordsOfRun(ctx.db, a.steps.runId)).toEqual(stepsBefore);
    expect(a.tokenRepo.verify(a.taskId, a.legacySecret)).toBe(false);
    expect(a.tokenRepo.verify(a.taskId, a.stepsSecret)).toBe(true);
    expect(windowRepo.findById(b.windowId)).toBeUndefined();
    expect(b.tokenRepo.verify(b.taskId, b.secret)).toBe(false);
    expect(ctx.db.prepare('SELECT tmux_window FROM runs WHERE id = ?').get(b.run.runId)).toEqual({ tmux_window: null });
  });

  it('steps のタスク A を改名すると windows の行だけが変わり、実行の行と steps の記録は変わらない（実 SQLite）', () => {
    const ctx = setup();
    const a = setupLegacyWindowAndSteps(ctx);
    const windowRepo = new SqliteWindowRepository(ctx.db);
    const runsBefore = runsForTask(ctx.db, a.taskId);
    const stepsBefore = recordsOfRun(ctx.db, a.steps.runId);

    windowRepo.update(a.legacyWindowId, { tmuxTarget: 'azito:legacy-renamed', label: 'renamed', labelSource: 'user' });

    expect(windowRepo.findById(a.legacyWindowId)).toMatchObject({
      tmuxTarget: 'azito:legacy-renamed',
      muxRef: { kind: 'tmux', workspace: 'azito', window: 'legacy-renamed' },
      label: 'renamed',
    });
    expect(runsForTask(ctx.db, a.taskId)).toEqual(runsBefore);
    expect(recordsOfRun(ctx.db, a.steps.runId)).toEqual(stepsBefore);
    expect(a.tokenRepo.verify(a.taskId, a.legacySecret)).toBe(true);
    expect(a.tokenRepo.verify(a.taskId, a.stepsSecret)).toBe(true);
  });

});
