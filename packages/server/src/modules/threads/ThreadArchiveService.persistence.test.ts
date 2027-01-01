import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { KeyedMutex } from '../../shared/keyedMutex';
import { taskResourceName } from '../../shared/resourceNames';
import type { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { TaskCleanupService, type TaskCleanupDeps } from '../tasks/TaskCleanupService';
import { TaskThreadRunCloser } from '../tasks/TaskThreadRunCloser';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { ThreadArchiveService } from './ThreadArchiveService';
import { ThreadGate } from './ThreadGate';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import type { IExecutionLogRepository } from '../tasks/ExecutionLog';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import type { ExecuteTaskUseCase } from '../tasks/execution/ExecuteTaskUseCase';
import type { Task } from '../tasks/Task';
import { NO_CONVERSATIONS } from '../tasks/testing/noConversations';
import { UNGUARDED_FOLDERS } from '../tasks/testing/unguardedFolders';

let db: SqliteDatabase;
let taskRepo: SqliteTaskRepository;
let threadRepo: SqliteThreadRepository;
let windowRepo: SqliteWindowRepository;
let logRepo: { append: ReturnType<typeof vi.fn>; findByTask: () => []; findByRun: () => []; findByUnit: () => [] };
let auditLog: { record: ReturnType<typeof vi.fn> };
let events: EventEmitter;
let closeWindow: ReturnType<typeof vi.fn>;
let removeWorktree: ReturnType<typeof vi.fn>;
let archiveService: ThreadArchiveService;
let gate: ThreadGate;

const noop = (): void => undefined;

function serverConfig() {
  return {
    name: 'srv', type: 'local' as const, host: '', agentPort: null, agentToken: null, agentVersion: null,
    sshHost: null, hostProfile: null, sshHostFingerprint: null, defaultMux: 'tmux' as const, muxRuntime: 'system' as const,
    isolationIntent: false, isolationVerifiedAt: null, isolationReport: null, isolationCleanupReport: null, createdAt: '',
  };
}

function archiveColumns(id: number): { archived_at: string | null; archived_with_parent: number } {
  return db.prepare('SELECT archived_at, archived_with_parent FROM tasks WHERE id = ?').get(id) as {
    archived_at: string | null;
    archived_with_parent: number;
  };
}

function addRunState(id: number, pendingApproval: boolean): void {
  const run = taskRepo.currentRun(id);
  taskRepo.updateRun(run, {
    status: 'review',
    tmuxWindow: `w${id}`,
    worktreePath: `/repo/.worktrees/${taskResourceName(id)}`,
    worktreeBranch: `feat/${id}`,
  });
  if (pendingApproval) {
    expect(taskRepo.recordExecutionGateBlock(run, {
      pendingOperation: 'execute',
      priorStatus: 'review',
      manifestHash: `h-${id}`,
    })).toBe(true);
  }
}

function addPrimaryWindow(taskId: number): number {
  return windowRepo.add({
    ownerType: 'task',
    projectId: 1,
    taskId,
    serverName: 'srv',
    tmuxTarget: `azito:w${taskId}`,
    label: `w${taskId}`,
    isPrimary: true,
    windowType: 'agent',
    workerType: 'claude',
    workerModel: null,
    agentSessionId: null,
    launchCommand: null,
    workingDirectory: null,
    paneLayout: null,
    sleeping: false,
  });
}

function makeArchiveService(): ThreadArchiveService {
  const projectServer = {
    projectId: 1, serverName: 'srv', workingDirectory: '/repo', branch: 'main', tmuxSession: 'azito',
    inputPolicy: 'manual-approval' as const, distributeCode: false, distributionRepositoryId: null,
  };
  const files = { platform: 'linux' as const, realpath: vi.fn(async (p: string) => p) };
  const cleanupDeps: TaskCleanupDeps = {
    serverRepo: { findByName: vi.fn(() => serverConfig()) } as unknown as TaskCleanupDeps['serverRepo'],
    worktreeServiceFactory: {
      create: vi.fn(() => ({ remove: removeWorktree })),
    } as unknown as TaskCleanupDeps['worktreeServiceFactory'],
    transportFactory: {
      getTransport: vi.fn(() => ({ files: () => files })),
      hostProfileFor: vi.fn(() => ({ platform: 'linux', arch: 'x64' })),
    } as unknown as TaskCleanupDeps['transportFactory'],
    projectServerRepo: {
      find: vi.fn(() => projectServer),
      findByProject: vi.fn(() => [projectServer]),
    } as unknown as TaskCleanupDeps['projectServerRepo'],
    projectRepo: {
      findById: vi.fn(() => ({ id: 1, defaultUnitId: 7 })),
    } as unknown as TaskCleanupDeps['projectRepo'],
    muxDriverRegistry: { resolve: vi.fn(() => ({ closeWindow })) } as unknown as TaskCleanupDeps['muxDriverRegistry'],
    windowRepo,
    logRepo: logRepo as unknown as IExecutionLogRepository,
    taskRepo: { stepsHold: () => null },
    taskTempFiles: { hubScanDirs: () => [] } as unknown as TaskTempFiles,
    folders: UNGUARDED_FOLDERS,
  };
  const cleanup = new TaskCleanupService(cleanupDeps);
  const closer = new TaskThreadRunCloser({
    stopStepRuns: async () => [],
    taskRepo,
    taskCleanupService: cleanup,
    executeTaskUseCase: { stopByTaskId: vi.fn(() => false), events } as unknown as ExecuteTaskUseCase,
    windowRepo,
    projectRepo: { findById: vi.fn(() => ({ id: 1, defaultUnitId: 7 })) } as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]['projectRepo'],
    logRepo: logRepo as unknown as IExecutionLogRepository,
    auditLog: auditLog as unknown as AuditLogService,
    log: { warn: noop },
  });
  return new ThreadArchiveService(threadRepo, closer, NO_CONVERSATIONS, gate);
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
  closeWindow = vi.fn()
    .mockRejectedValueOnce(new MuxDriverUnavailableError('tmux', 'daemon_unreachable'))
    .mockResolvedValue({ stdout: '', stderr: '', code: 0 });
  removeWorktree = vi.fn(async () => undefined);
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')").run();
  db.prepare("INSERT INTO servers (name, type) VALUES ('srv', 'local')").run();
  vi.spyOn(console, 'warn').mockImplementation(noop);
  vi.spyOn(console, 'error').mockImplementation(noop);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('ThreadArchiveService archives a pending approval once, after cleanup succeeds (real DB)', () => {
  it('a standalone task whose window close fails once stays failed and can be archived by retrying', async () => {
    const id = Number(db.prepare(
      "INSERT INTO tasks (project_id, title, server_name, input_trust, base_branch) VALUES (1, 't', 'srv', 'trusted', 'main')",
    ).run().lastInsertRowid);
    addRunState(id, true);
    const windowId = addPrimaryWindow(id);
    const worktreePath = `/repo/.worktrees/${taskResourceName(id)}`;
    archiveService = makeArchiveService();

    await expect(archiveService.archive(id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.toBeInstanceOf(MuxDriverUnavailableError);

    expect(taskRepo.findById(id)).toMatchObject({ status: 'failed', pendingOperation: null });
    expect(archiveColumns(id)).toEqual({ archived_at: null, archived_with_parent: 0 });
    expect(windowRepo.findByTask(id).map((w) => w.id)).toEqual([windowId]);
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(logRepo.append).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: id }),
      7,
      'status_change',
      { status: 'failed', reason: 'execution_denied', message: expect.any(String) },
    );

    await archiveService.archive(id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(taskRepo.findById(id)?.status).toBe('archived');
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));
    expect(windowRepo.findByTask(id)).toEqual([]);
    expect(removeWorktree).toHaveBeenCalledWith('/repo', worktreePath);
    expect(closeWindow).toHaveBeenCalledTimes(2);
    expect(threadRepo.find(id)?.archivedAt).toEqual(expect.any(String));
  });

  it('a subthread whose window close fails once stays failed and is archived with its parent on retry', async () => {
    const root = threadRepo.create({ projectId: 1, parentId: null, title: 'root' });
    const child = threadRepo.create({ projectId: 1, parentId: root.id, title: 'child' });
    taskRepo.update(child.id, { serverName: 'srv', baseBranch: 'main' });
    addRunState(child.id, true);
    const windowId = addPrimaryWindow(child.id);
    const worktreePath = `/repo/.worktrees/${taskResourceName(child.id)}`;
    archiveService = makeArchiveService();

    await expect(archiveService.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.toBeInstanceOf(MuxDriverUnavailableError);

    expect(taskRepo.findById(child.id)).toMatchObject({
      status: 'failed',
      pendingOperation: null,
      pendingOperationPriorStatus: null,
    } satisfies Partial<Task>);
    expect(archiveColumns(child.id)).toEqual({ archived_at: null, archived_with_parent: 0 });
    expect(archiveColumns(root.id)).toEqual({ archived_at: null, archived_with_parent: 0 });
    expect(windowRepo.findByTask(child.id).map((w) => w.id)).toEqual([windowId]);
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(closeWindow).toHaveBeenCalledTimes(1);

    await archiveService.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(taskRepo.findById(child.id)?.status).toBe('archived');
    // The root never ran: it is archived without being given a run.
    expect(taskRepo.findById(root.id)?.status).toBe('open');
    expect(db.prepare('SELECT COUNT(*) FROM runs WHERE task_id = ?').pluck().get(root.id)).toBe(0);
    expect(archiveColumns(child.id)).toEqual({ archived_at: expect.any(String), archived_with_parent: 1 });
    expect(archiveColumns(root.id)).toEqual({ archived_at: expect.any(String), archived_with_parent: 0 });
    expect(windowRepo.findByTask(child.id)).toEqual([]);
    expect(removeWorktree).toHaveBeenCalledWith('/repo', worktreePath);
    expect(closeWindow).toHaveBeenCalledTimes(2);
    expect(threadRepo.find(child.id)?.archivedAt).toEqual(expect.any(String));
    expect(threadRepo.find(root.id)?.archivedAt).toEqual(expect.any(String));
  });
});
