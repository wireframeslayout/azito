import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { KeyedMutex } from '../../shared/keyedMutex';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ThreadArchiveService } from '../threads/ThreadArchiveService';
import { ThreadGate } from '../threads/ThreadGate';
import { TaskThreadRunCloser } from './TaskThreadRunCloser';
import { TaskCleanupService, type TaskCleanupDeps } from './TaskCleanupService';
import { TaskRestoreService, type TaskRestoreDeps } from './TaskRestoreService';
import { denyPendingApproval } from './execution/ExecutionApprovalDecision';
import { ExecutionGatePendingApprovalError } from './execution/ExecutionGate';
import type { Task } from './Task';
import type { RunRef } from '../runs/Run';
import type { IExecutionLogRepository } from './ExecutionLog';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import type { ExecuteTaskUseCase } from './execution/ExecuteTaskUseCase';
import { NO_CONVERSATIONS } from './testing/noConversations';
import { UNGUARDED_FOLDERS } from './testing/unguardedFolders';

let db: SqliteDatabase;
let taskRepo: SqliteTaskRepository;
let threadRepo: SqliteThreadRepository;
let windowRepo: SqliteWindowRepository;
let archiveService: ThreadArchiveService;
let gate: ThreadGate;
let logRepo: { append: ReturnType<typeof vi.fn>; findByTask: () => []; findByRun: () => []; findByUnit: () => [] };
let auditLog: { record: ReturnType<typeof vi.fn> };
let events: EventEmitter;

const noop = (): void => undefined;

function addTask(extra: { inputTrust?: string; serverName?: string | null; status?: string } = {}): number {
  const made = db.prepare(
    `INSERT INTO tasks (project_id, title, server_name, input_trust, base_branch)
     VALUES (1, 't', ?, ?, 'main')`,
  ).run(extra.serverName === undefined ? 'srv' : extra.serverName, extra.inputTrust ?? 'trusted');
  const id = Number(made.lastInsertRowid);
  if (extra.status) taskRepo.updateStatus(taskRepo.currentRun(id), extra.status as Task['status']);
  return id;
}

function archiveColumns(id: number): { archived_at: string | null; archived_with_parent: number } {
  return db.prepare('SELECT archived_at, archived_with_parent FROM tasks WHERE id = ?').get(id) as {
    archived_at: string | null;
    archived_with_parent: number;
  };
}

function runRow(run: RunRef): { status: string; end_reason: string | null; started_at: string | null } {
  return db.prepare('SELECT status, end_reason, started_at FROM runs WHERE id = ?').get(run.runId) as {
    status: string;
    end_reason: string | null;
    started_at: string | null;
  };
}

function makeCleanup(): TaskCleanupService {
  const deps: TaskCleanupDeps = {
    serverRepo: { findByName: vi.fn(() => null) } as unknown as TaskCleanupDeps['serverRepo'],
    worktreeServiceFactory: { create: vi.fn() } as unknown as TaskCleanupDeps['worktreeServiceFactory'],
    transportFactory: { getTransport: vi.fn(), hostProfileFor: vi.fn(() => null) } as unknown as TaskCleanupDeps['transportFactory'],
    projectServerRepo: { find: vi.fn(() => null), findByProject: vi.fn(() => []) } as unknown as TaskCleanupDeps['projectServerRepo'],
    projectRepo: { findById: vi.fn(() => ({ id: 1, defaultUnitId: null })) } as unknown as TaskCleanupDeps['projectRepo'],
    muxDriverRegistry: { resolve: vi.fn(() => ({ closeWindow: vi.fn(async () => ({ stdout: '', stderr: '', code: 0 })) })) } as unknown as TaskCleanupDeps['muxDriverRegistry'],
    windowRepo,
    logRepo: logRepo as unknown as IExecutionLogRepository,
    taskRepo: { stepsHold: () => null },
    taskTempFiles: new TaskTempFiles('/tmp', 'linux'),
    folders: UNGUARDED_FOLDERS,
  };
  return new TaskCleanupService(deps);
}

function makeArchiveService(cleanup: TaskCleanupService = makeCleanup()): ThreadArchiveService {
  const closer = new TaskThreadRunCloser({
    stopStepRuns: async () => [],
    taskRepo,
    taskCleanupService: cleanup,
    executeTaskUseCase: { stopByTaskId: vi.fn(() => false), events } as unknown as ExecuteTaskUseCase,
    windowRepo,
    projectRepo: { findById: vi.fn(() => ({ id: 1, defaultUnitId: null })) } as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]['projectRepo'],
    logRepo: logRepo as unknown as IExecutionLogRepository,
    auditLog: auditLog as unknown as AuditLogService,
    log: { warn: noop },
  });
  return new ThreadArchiveService(threadRepo, closer, NO_CONVERSATIONS, gate);
}

function makeRestore(serverPresent: boolean): TaskRestoreService {
  const server = {
    name: 'srv', type: 'local' as const, host: '', agentPort: null, agentToken: null, agentVersion: null,
    sshHost: null, hostProfile: null, sshHostFingerprint: null, defaultMux: 'tmux' as const, muxRuntime: 'system' as const,
    isolationIntent: false, isolationVerifiedAt: null, isolationReport: null, isolationCleanupReport: null, createdAt: '',
  };
  const project = {
    id: 1, name: 'Project', slug: 'project', description: null, repositoryUrl: null, defaultBranch: 'main',
    sidekickPrompt: null, icon: null, color: null, defaultUnitId: null, servers: [], repositories: [], windows: [],
    createdAt: '2026-01-01', updatedAt: '2026-01-01',
  };
  const projectServer = {
    projectId: 1, serverName: 'srv', workingDirectory: null, branch: 'main', tmuxSession: 'azito',
    inputPolicy: 'manual-approval' as const, distributeCode: false, distributionRepositoryId: null,
  };
  const deps = {
    taskRepo,
    serverRepo: { findByName: vi.fn(() => (serverPresent ? server : null)) },
    projectRepo: { findById: vi.fn(() => project) },
    projectServerRepo: {
      find: vi.fn(() => projectServer),
      findByProject: vi.fn(() => [projectServer]),
    },
    unitRepo: { findById: vi.fn(() => null) },
    windowRepo,
    projectSecretRepo: { findByProject: vi.fn(() => []) },
    muxDriverRegistry: { resolve: vi.fn() },
    worktreeServiceFactory: { create: vi.fn() },
    transportFactory: { getTransport: vi.fn(() => ({})), hostProfileFor: vi.fn(() => ({ platform: 'linux', arch: 'x64' })) },
    sessionStrategyFactory: { create: vi.fn(), conversations: {} },
    contentExtractor: { generateSlug: vi.fn(async () => 's') },
    logRepo: logRepo as unknown as IExecutionLogRepository,
    unitTypeLoader: { get: vi.fn(() => undefined) },
    sidekickLoader: { findByName: vi.fn(), list: vi.fn(() => []) },
    events,
    paneEnvService: { buildEnvForNewWindow: vi.fn(), revokeGeneration: vi.fn(), revokeForDestroyedWindow: vi.fn() },
    serverIsolationMutex: new KeyedMutex(),
    scopedAuthEnabled: false,
    fetchDistributionService: null,
    distributionStateRepo: null,
    hubGitIdentity: null,
    folders: UNGUARDED_FOLDERS,
    threadGate: gate,
  };
  return new TaskRestoreService(deps as unknown as TaskRestoreDeps);
}

function gateBlockedSecondRun(id: number, priorStatus: Task['status'] = 'review'): { first: RunRef; second: RunRef } {
  const first = taskRepo.startRun(id, { unitId: null, serverName: 'srv' });
  taskRepo.updateRun(first, { status: priorStatus });
  const second = taskRepo.prepareRun(id);
  expect(taskRepo.recordExecutionGateBlock(second, {
    pendingOperation: 'execute',
    priorStatus,
    manifestHash: 'h-before-archive',
  })).toBe(true);
  return { first, second };
}

beforeEach(() => {
  db = openDatabase(':memory:');
  const tokens = new SqliteTaskTokenRepository(db);
  taskRepo = new SqliteTaskRepository(db, tokens);
  threadRepo = new SqliteThreadRepository(db);
  gate = new ThreadGate(threadRepo, new KeyedMutex());
  windowRepo = new SqliteWindowRepository(db);
  logRepo = { append: vi.fn(() => true), findByTask: () => [], findByRun: () => [], findByUnit: () => [] };
  auditLog = { record: vi.fn() };
  events = new EventEmitter();
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')").run();
  db.prepare("INSERT INTO servers (name, type) VALUES ('srv', 'local')").run();
  vi.spyOn(console, 'warn').mockImplementation(noop);
  vi.spyOn(console, 'error').mockImplementation(noop);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('archived_at follows the latest run across archive and restore (real DB)', () => {
  it('a restore that fails after withdrawing an archived approval-waiting run keeps the task archived and can be tried again', async () => {
    const id = addTask();
    const { first, second } = gateBlockedSecondRun(id);
    archiveService = makeArchiveService();
    await archiveService.archive(id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(taskRepo.findById(id)?.status).toBe('archived');
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));
    expect(runRow(second)).toMatchObject({ status: 'archived' });
    expect(runRow(second).end_reason).toBeNull();

    const restore = makeRestore(false);
    await expect(restore.restore(taskRepo.findById(id)!, { warn: noop })).rejects.toThrow("Server 'srv' not found");

    expect(taskRepo.findById(id)?.status).toBe('archived');
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));
    expect(runRow(first)).toMatchObject({ status: 'archived' });
    expect(db.prepare('SELECT id FROM runs WHERE id = ?').get(second.runId)).toBeUndefined();

    await expect(restore.restore(taskRepo.findById(id)!, { warn: noop })).rejects.toThrow("Server 'srv' not found");
    expect(taskRepo.findById(id)?.status).toBe('archived');
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));
  });

  it('a restore stopped by the real approval gate keeps archived as the prior status and can be tried again after denial', async () => {
    const id = addTask({ inputTrust: 'untrusted' });
    const { first, second } = gateBlockedSecondRun(id);
    archiveService = makeArchiveService();
    await archiveService.archive(id, OPERATOR_PRINCIPAL, { endConversations: false });
    expect(taskRepo.findById(id)?.status).toBe('archived');

    const restore = makeRestore(true);
    await expect(restore.restore(taskRepo.findById(id)!, { warn: noop })).rejects.toBeInstanceOf(ExecutionGatePendingApprovalError);

    expect(runRow(first)).toMatchObject({ status: 'pending_approval' });
    expect(db.prepare('SELECT id FROM runs WHERE id = ?').get(second.runId)).toBeUndefined();
    expect(taskRepo.findById(id)).toMatchObject({
      status: 'pending_approval',
      pendingOperation: 'restore',
      pendingOperationPriorStatus: 'archived',
    });
    expect(archiveColumns(id).archived_at).toBeNull();

    const task = taskRepo.findById(id)!;
    const outcome = denyPendingApproval(
      {
        taskRepo,
        logRepo: logRepo as unknown as IExecutionLogRepository,
        executeTaskUseCase: { events } as unknown as ExecuteTaskUseCase,
        auditLog: auditLog as unknown as AuditLogService,
      },
      task,
      null,
      null,
    );
    expect(outcome).toEqual({ consumed: true, status: 'archived' });
    expect(taskRepo.findById(id)).toMatchObject({ status: 'archived', pendingOperation: null });
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));

    await expect(restore.restore(taskRepo.findById(id)!, { warn: noop })).rejects.toBeInstanceOf(ExecutionGatePendingApprovalError);
    expect(taskRepo.findById(id)).toMatchObject({
      status: 'pending_approval',
      pendingOperation: 'restore',
      pendingOperationPriorStatus: 'archived',
    });
  });

  it('withdrawing a failed successor returns to the archived previous run', () => {
    const id = addTask();
    const first = taskRepo.startRun(id, { unitId: null, serverName: 'srv' });
    taskRepo.updateRun(first, { status: 'archived' });
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));

    const second = taskRepo.prepareRun(id);
    taskRepo.updateRun(second, { status: 'failed' });
    expect(taskRepo.findById(id)?.status).toBe('failed');
    expect(archiveColumns(id).archived_at).toBeNull();

    const continued = taskRepo.continueRun(id);
    expect(continued).toEqual(first);
    expect(db.prepare('SELECT id FROM runs WHERE id = ?').get(second.runId)).toBeUndefined();
    expect(runRow(first)).toMatchObject({ status: 'archived' });
    expect(taskRepo.findById(id)?.status).toBe('archived');
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));
  });

  it('a status write to the previous run while a successor has not started follows the successor run', () => {
    const id = addTask();
    const first = taskRepo.startRun(id, { unitId: null, serverName: 'srv' });
    taskRepo.updateRun(first, { status: 'review' });
    const second = taskRepo.prepareRun(id);

    taskRepo.updateRun(first, { status: 'archived' });
    expect(runRow(first).status).toBe('archived');
    expect(runRow(second).status).toBe('review');
    expect(taskRepo.findById(id)?.status).toBe('review');
    expect(archiveColumns(id).archived_at).toBeNull();

    taskRepo.updateRun(second, { status: 'archived' });
    taskRepo.updateRun(first, { status: 'failed' });
    expect(runRow(first).status).toBe('failed');
    expect(runRow(second).status).toBe('archived');
    expect(taskRepo.findById(id)?.status).toBe('archived');
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));
  });
});
