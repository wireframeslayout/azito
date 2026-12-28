import { describe, it, expect, vi, afterEach } from 'vitest';
import Database from 'better-sqlite3';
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
import { SqliteRunRepository } from './SqliteRunRepository';
import { RunEngineUnsupportedError } from './runEngine';
import type { Task } from '../tasks/Task';
import type { Unit } from '../units/Unit';
import type { ServerConfig } from '../servers/Server';
import type { ProjectDetail } from '../projects/Project';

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

function snapshot(db: Database.Database) {
  return {
    runs: db.prepare('SELECT * FROM runs ORDER BY id').all(),
    executionLog: db.prepare('SELECT * FROM execution_log ORDER BY id').all(),
    agentTurns: db.prepare('SELECT * FROM agent_turns ORDER BY id').all(),
    windows: db.prepare('SELECT * FROM windows ORDER BY id').all(),
    tasks: db.prepare('SELECT * FROM tasks ORDER BY id').all(),
  };
}

function createTask(ctx: Ctx): number {
  const taskId = ctx.taskRepo.create({ ...makeTask(), projectId: PROJECT_ID, unitId: UNIT_ID, serverName: SERVER_NAME });
  ctx.db.prepare(
    "INSERT INTO windows (owner_type, task_id, server_name, tmux_target, label, is_primary, window_type) VALUES ('task', ?, ?, ?, 'task', 1, 'agent')",
  ).run(taskId, SERVER_NAME, `azito:task-${taskId}`);
  return taskId;
}

function place() {
  return { unitId: UNIT_ID, serverName: SERVER_NAME };
}

function buildRecovery(ctx: Ctx) {
  const muxDriverRegistry = {
    resolve: vi.fn(() => {
      throw new Error('mux must not be touched');
    }),
    availabilityFor: vi.fn(),
    supportedKinds: vi.fn(() => ['tmux' as const]),
  };
  const resumeStateMachine = vi.fn(async () => {});
  const executeTaskUseCase = {
    getRunning: vi.fn(() => ({})),
    resumeStateMachine,
    isPushCompleted: vi.fn(async () => false),
  };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const unitTypeLoader = {
    get: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases: [] })),
    getOrThrow: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases: [] })),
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

function buildExecuteUseCase(ctx: Ctx) {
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
    { find: () => projectServer, findByProject: () => [projectServer], findByProjects: () => new Map(), findByServer: () => [] } as never,
    { list: () => [], findByName: () => null, findDefaultForPhase: () => { throw new Error('unused'); }, invalidateCache: () => {} } as never,
    ctx.logRepo,
    { create: vi.fn() } as never,
    { findPullRequestByBranch: vi.fn(async () => null) } as never,
    {
      taskTempServer: vi.fn(async () => ({ type: 'local' as const })),
      getFileOps: vi.fn(() => ({})),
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
      check: vi.fn(async () => ({
        ok: true, reasons: [], memAvailablePercent: null, loadPerCore: null,
        memAvailablePercentMin: 10, loadPerCoreMax: 2, skipped: null,
      })),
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
  );
  return { useCase, tmux, windowRepo };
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
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(second.runId);
    ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(second, { status: 'review' });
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
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(second.runId);
    ctx.taskRepo.startRun(taskId, place());
    ctx.taskRepo.updateRun(second, { status: 'review' });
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
    ctx.db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(second.runId);
    const startedSecond = ctx.taskRepo.startRun(taskId, place());
    expect(startedSecond.runId).toBe(second.runId);
    ctx.taskRepo.updateRun(second, { status: 'review' });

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
});
