import { EventEmitter } from 'events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { KeyedMutex } from '../../shared/keyedMutex';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ThreadArchiveService } from '../threads/ThreadArchiveService';
import { ThreadGate } from '../threads/ThreadGate';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import tasksRoutes from './routes';
import type { TasksRouteOptions } from './routes';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';
import { TaskCleanupService, type TaskCleanupDeps } from './TaskCleanupService';
import { TaskThreadRunCloser } from './TaskThreadRunCloser';
import { decideExecutionApproval } from './execution/ExecutionApprovalDecision';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import type { IExecutionLogRepository } from './ExecutionLog';
import { NO_CONVERSATIONS } from './testing/noConversations';
import { mapAppError } from '../../app/mapAppError';
import { SessionError } from '../sessions/Session';
import { UNGUARDED_FOLDERS } from './testing/unguardedFolders';

let db: SqliteDatabase;
let taskRepo: SqliteTaskRepository;
let threadRepo: SqliteThreadRepository;
let windowRepo: SqliteWindowRepository;
let gate: ThreadGate;
let archiveService: ThreadArchiveService;
let closeWindow: ReturnType<typeof vi.fn>;
let removeWorktree: ReturnType<typeof vi.fn>;
let stopByTaskId: ReturnType<typeof vi.fn>;
let logRepo: { append: ReturnType<typeof vi.fn>; findByTask: () => []; findByRun: () => []; findByUnit: () => [] };
let auditLog: { record: ReturnType<typeof vi.fn> };
let events: EventEmitter;
let restoreMock: ReturnType<typeof vi.fn>;

const noop = (): void => undefined;

function serverConfig() {
  return {
    name: 'srv', type: 'local' as const, host: '', agentPort: null, agentToken: null, agentVersion: null,
    sshHost: null, hostProfile: null, sshHostFingerprint: null, defaultMux: 'tmux' as const, muxRuntime: 'system' as const,
    isolationIntent: false, isolationVerifiedAt: null, isolationReport: null, isolationCleanupReport: null, createdAt: '',
  };
}

function projectServer() {
  return {
    projectId: 1, serverName: 'srv', workingDirectory: '/repo', branch: null, tmuxSession: 'azito',
    inputPolicy: 'allow' as const, distributeCode: false, distributionRepositoryId: null,
  };
}

function projectDetail() {
  return {
    id: 1, name: 'P', slug: 'p', description: null, repositoryUrl: null, defaultBranch: null,
    sidekickPrompt: null, icon: null, color: null, defaultUnitId: 7, servers: [], repositories: [], windows: [],
    createdAt: '', updatedAt: '',
  };
}

function buildArchive(): ThreadArchiveService {
  const files = { platform: 'linux' as const, realpath: vi.fn(async (p: string) => p) };
  const cleanupDeps: TaskCleanupDeps = {
    serverRepo: { findByName: vi.fn(() => serverConfig()) } as unknown as TaskCleanupDeps['serverRepo'],
    worktreeServiceFactory: { create: vi.fn(() => ({ remove: removeWorktree })) } as unknown as TaskCleanupDeps['worktreeServiceFactory'],
    transportFactory: {
      getTransport: vi.fn(() => ({ files: () => files })),
      hostProfileFor: vi.fn(() => ({ platform: 'linux', arch: 'x64' })),
    } as unknown as TaskCleanupDeps['transportFactory'],
    projectServerRepo: {
      find: vi.fn(() => projectServer()),
      findByProject: vi.fn(() => [projectServer()]),
    } as unknown as TaskCleanupDeps['projectServerRepo'],
    projectRepo: { findById: vi.fn(() => projectDetail()) } as unknown as TaskCleanupDeps['projectRepo'],
    muxDriverRegistry: { resolve: vi.fn(() => ({ closeWindow, closePane: vi.fn() })) } as unknown as TaskCleanupDeps['muxDriverRegistry'],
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
    executeTaskUseCase: { stopByTaskId, events } as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]['executeTaskUseCase'],
    windowRepo,
    projectRepo: { findById: vi.fn(() => ({ id: 1, defaultUnitId: 7 })) } as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]['projectRepo'],
    logRepo: logRepo as unknown as IExecutionLogRepository,
    auditLog: auditLog as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]['auditLog'],
    log: { warn: noop },
  });
  return new ThreadArchiveService(threadRepo, closer, NO_CONVERSATIONS, gate);
}

function makeRouteOpts(): TasksRouteOptions {
  const files = { platform: 'linux' as const, realpath: vi.fn(async (p: string) => p) };
  const opts = {
    taskTempFiles: new TaskTempFiles('/tmp', 'linux'),
    folders: UNGUARDED_FOLDERS,
    taskRepo,
    muxDriverRegistry: { resolve: vi.fn(() => ({ closeWindow, closePane: vi.fn() })), supportedKinds: () => ['tmux'] },
    projectRepo: { findById: vi.fn(() => projectDetail()), findByProject: vi.fn(() => []) },
    projectServerRepo: {
      find: vi.fn(() => projectServer()),
      findByProject: vi.fn(() => [projectServer()]),
      findByServer: vi.fn(() => []),
    },
    logRepo,
    executeTaskUseCase: { stopByTaskId, events, execute: vi.fn(), followUp: vi.fn(), resumeStateMachine: vi.fn() },
    unitRepo: { findById: vi.fn(() => ({ id: 7, name: 'u', unitType: 'devops' })) },
    serverRepo: {
      findByName: vi.fn(() => serverConfig()),
      findAll: vi.fn(() => []),
      findMetaByNames: vi.fn(() => []),
    },
    worktreeServiceFactory: { create: vi.fn(() => ({ remove: removeWorktree })) },
    transportFactory: {
      getTransport: vi.fn(() => ({ files: () => files })),
      hostProfileFor: vi.fn(() => ({ platform: 'linux', arch: 'x64' })),
    },
    windowRepo,
    respawnService: { respawn: vi.fn(), resumeLegacySession: vi.fn() },
    taskRestoreService: { restore: restoreMock },
    unitTypeLoader: { get: vi.fn(() => undefined), getOrThrow: vi.fn(() => ({ name: 'devops', phases: [] })) },
    sidekickLoader: { list: vi.fn(() => []), findByName: vi.fn(() => undefined) },
    projectSecretRepo: { findByProject: vi.fn(() => []) },
    auditLogService: auditLog,
    originationService: { create: vi.fn(() => 1) },
    taskTokenRepo: { issue: vi.fn(), verify: vi.fn(() => false), revokeAllForTask: vi.fn(() => 0), issueNextGeneration: vi.fn(), getActiveGeneration: vi.fn(() => null) },
    destroyPrimaryTaskWindow: vi.fn(async () => ({ success: true, alreadyGone: true, result: { stdout: '', stderr: '', code: 0 } })),
    scopedAuthEnabled: true,
    threadArchiveService: archiveService,
    threadGate: gate,
  };
  return opts as unknown as TasksRouteOptions;
}

function createTask(title = 't', parentId: number | null = null): number {
  const thread = threadRepo.create({ title, projectId: 1, parentId });
  taskRepo.update(thread.id, { serverName: 'srv', inputTrust: 'trusted' });
  return thread.id;
}

function seedActive(id: number, tmuxWindow = `w${id}`): { taskId: number; runId: number } {
  const run = taskRepo.startRun(id, { unitId: null, serverName: 'srv' });
  taskRepo.updateRun(run, { status: 'in_progress', tmuxWindow });
  return run;
}

function addPrimaryWindow(taskId: number, tmuxWindow: string): number {
  return windowRepo.add({
    ownerType: 'task',
    projectId: 1,
    taskId,
    serverName: 'srv',
    tmuxTarget: `azito:${tmuxWindow}`,
    label: tmuxWindow,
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

function archivedAt(id: number): string | null {
  const row = db.prepare('SELECT archived_at FROM tasks WHERE id = ?').get(id) as { archived_at: string | null };
  return row.archived_at;
}

beforeEach(() => {
  db = openDatabase(':memory:');
  const tokens = new SqliteTaskTokenRepository(db);
  taskRepo = new SqliteTaskRepository(db, tokens);
  threadRepo = new SqliteThreadRepository(db);
  gate = new ThreadGate(threadRepo, new KeyedMutex());
  windowRepo = new SqliteWindowRepository(db);
  closeWindow = vi.fn(async () => ({ stdout: '', stderr: '', code: 0 }));
  removeWorktree = vi.fn(async () => undefined);
  stopByTaskId = vi.fn(() => false);
  logRepo = { append: vi.fn(() => true), findByTask: () => [], findByRun: () => [], findByUnit: () => [] };
  auditLog = { record: vi.fn() };
  events = new EventEmitter();
  restoreMock = vi.fn(async () => ({ tmuxTarget: 'azito:w1', worktreePath: null }));
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', NULL)").run();
  db.prepare("INSERT INTO servers (name, type) VALUES ('srv', 'local')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (7, 'u')").run();
  archiveService = buildArchive();
  vi.spyOn(console, 'warn').mockImplementation(noop);
  vi.spyOn(console, 'error').mockImplementation(noop);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('PUT /api/tasks/:id re-reads under the thread lock (real DB and gate)', () => {
  it('rejects a {status} sent while execute becomes pending_approval instead of overwriting the pending approval', async () => {
    const id = createTask();
    const run = seedActive(id);
    const opts = makeRouteOpts();
    const app = Fastify();
    await app.register(tasksRoutes, opts);
    await app.ready();

    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const started = new Promise<void>((r) => { entered = r; });
    const holding = gate.withActive(id, async () => {
      entered();
      await hold;
    });
    await started;

    const firstRead = new Promise<void>((r) => {
      const original = taskRepo.findById.bind(taskRepo);
      taskRepo.findById = vi.fn((taskId: number) => {
        const found = original(taskId);
        r();
        return found;
      });
    });
    const put = app.inject({ method: 'PUT', url: `/api/tasks/${id}`, payload: { status: 'in_progress' } });
    await firstRead;

    expect(taskRepo.recordExecutionGateBlock(run, { pendingOperation: 'execute', priorStatus: 'in_progress', manifestHash: 'h' })).toBe(true);
    release();
    await holding;
    const res = await put;

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: `Task ${id} is pending_approval; its status cannot be changed via PUT. Approve or deny via POST /api/tasks/${id}/approve-execution (denial clears the pending approval).`,
    });
    expect(taskRepo.findById(id)).toMatchObject({ status: 'pending_approval', pendingOperation: 'execute' });
  });

  it('keeps a title changed while the PUT waited, and passes the fields not sent as undefined', async () => {
    const id = createTask('original');
    taskRepo.update(id, {
      description: 'original description', unitId: 7, serverName: 'srv', priority: 1,
      selfReviewMaxAttempts: 3, requirePlanApproval: true, baseBranch: 'main', targetBranch: 'next',
      skipPr: true, workingDirectory: '/work', branch: 'feat/x', source: 'github', sourceRef: 'o/r#1',
      inputTrust: 'untrusted', sleepAfterPush: true,
    });
    const run = seedActive(id);
    taskRepo.updateRun(run, { worktreePath: '/w/path', worktreeBranch: 'feat/x', changedFiles: 'a.ts', prUrl: 'https://example.test/pr/1' });
    const opts = makeRouteOpts();
    const app = Fastify();
    await app.register(tasksRoutes, opts);
    await app.ready();

    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const started = new Promise<void>((r) => { entered = r; });
    const holding = gate.withActive(id, async () => {
      entered();
      await hold;
    });
    await started;

    let readByPut!: () => void;
    const firstRead = new Promise<void>((r) => {
      readByPut = r;
      const original = taskRepo.findById.bind(taskRepo);
      taskRepo.findById = vi.fn((taskId: number) => {
        const found = original(taskId);
        readByPut();
        return found;
      });
    });
    const put = app.inject({ method: 'PUT', url: `/api/tasks/${id}`, payload: { priority: 9, status: 'in_progress' } });
    await firstRead;

    taskRepo.update(id, { title: 'changed while waiting', description: 'changed description' });
    release();
    await holding;
    const res = await put;

    expect(res.statusCode).toBe(200);
    expect(taskRepo.findById(id)).toMatchObject({
      title: 'changed while waiting',
      description: 'changed description',
      priority: 9,
      unitId: 7,
      serverName: 'srv',
      selfReviewMaxAttempts: 3,
      requirePlanApproval: true,
      baseBranch: 'main',
      targetBranch: 'next',
      skipPr: true,
      workingDirectory: '/work',
      branch: 'feat/x',
      source: 'github',
      sourceRef: 'o/r#1',
      inputTrust: 'untrusted',
      sleepAfterPush: true,
    });
    const updatedRun = taskRepo.currentRun(id);
    expect(taskRepo.findByRun(updatedRun)).toMatchObject({
      worktreePath: '/w/path', worktreeBranch: 'feat/x', changedFiles: 'a.ts', prUrl: 'https://example.test/pr/1',
    });
  });

  it('does not wait for a start in progress when the status is not changed', async () => {
    const id = createTask('original');
    seedActive(id);
    const app = Fastify();
    await app.register(tasksRoutes, makeRouteOpts());
    await app.ready();
    let release!: () => void;
    const holding = gate.withActive(id, () => new Promise<void>((r) => { release = r; }));

    const res = await app.inject({ method: 'PUT', url: `/api/tasks/${id}`, payload: { title: 'renamed' } });

    expect(res.statusCode).toBe(200);
    expect(taskRepo.findById(id)?.title).toBe('renamed');
    release();
    await holding;
  });

  it('checks inputTrust against the row re-read under the lock', async () => {
    const id = createTask('t');
    taskRepo.update(id, { inputTrust: 'trusted', requirePlanApproval: true });
    seedActive(id);
    const opts = makeRouteOpts();
    const app = Fastify();
    await app.register(tasksRoutes, opts);
    await app.ready();

    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const started = new Promise<void>((r) => { entered = r; });
    const holding = gate.withActive(id, async () => {
      entered();
      await hold;
    });
    await started;

    const firstRead = new Promise<void>((r) => {
      let notified = false;
      const original = taskRepo.findById.bind(taskRepo);
      taskRepo.findById = vi.fn((taskId: number) => {
        const found = original(taskId);
        if (!notified) { notified = true; r(); }
        return found;
      });
    });
    const put = app.inject({ method: 'PUT', url: `/api/tasks/${id}`, payload: { require_plan_approval: false, status: 'in_progress' } });
    await firstRead;
    taskRepo.update(id, { inputTrust: 'untrusted' });
    release();
    await holding;
    const res = await put;

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'require_plan_approval cannot be disabled for an untrusted-origin task' });
    expect(taskRepo.findById(id)).toMatchObject({ inputTrust: 'untrusted', requirePlanApproval: true });
  });

  it('refuses archiving a parent with active subthreads, and allows it once they are archived', async () => {
    const root = createTask('root');
    const child = createTask('child', root);
    seedActive(root);
    const childRun = seedActive(child);
    taskRepo.updateRun(childRun, { tmuxWindow: 'wc' });
    addPrimaryWindow(child, 'wc');
    const opts = makeRouteOpts();
    const app = Fastify();
    await app.register(tasksRoutes, opts);
    await app.ready();

    const refused = await app.inject({ method: 'PUT', url: `/api/tasks/${root}`, payload: { status: 'archived' } });

    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({
      error: `Task ${root} has active subthreads; archive them first`, code: 'has_active_subthreads',
    });
    expect(archivedAt(root)).toBeNull();

    await archiveService.archive(child, OPERATOR_PRINCIPAL, { endConversations: false });
    expect(archivedAt(child)).not.toBeNull();

    const allowed = await app.inject({ method: 'PUT', url: `/api/tasks/${root}`, payload: { status: 'archived' } });
    expect(allowed.statusCode).toBe(200);
    expect(archivedAt(root)).not.toBeNull();
  });
});

describe('POST /api/tasks/:id/restore checks the archived status under the thread lock (real DB and gate)', () => {
  it('returns 400 when the task stopped being archived while the request waited for the lock', async () => {
    const id = createTask('t');
    const run = seedActive(id);
    taskRepo.updateStatus(run, 'archived');
    const opts = makeRouteOpts();
    const app = Fastify();
    await app.register(tasksRoutes, opts);
    await app.ready();

    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const started = new Promise<void>((r) => { entered = r; });
    const holding = gate.withThreadLock(id, async () => {
      entered();
      await hold;
    });
    await started;

    let restoreReachedGate!: () => void;
    const reachedGate = new Promise<void>((r) => { restoreReachedGate = r; });
    const originalWithActive = gate.withActive.bind(gate);
    gate.withActive = ((threadId: number, work: () => unknown) => {
      restoreReachedGate();
      return originalWithActive(threadId, work);
    }) as ThreadGate['withActive'];
    const restore = app.inject({ method: 'POST', url: `/api/tasks/${id}/restore` });
    await reachedGate;

    taskRepo.updateStatus(taskRepo.currentRun(id), 'open');
    release();
    await holding;
    const res = await restore;

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "Task status 'open' is not restorable" });
    expect(restoreMock).not.toHaveBeenCalled();
  });

  it('runs restore when the task is archived in the row re-read under the lock', async () => {
    const id = createTask('t');
    const run = seedActive(id);
    taskRepo.updateStatus(run, 'archived');
    const opts = makeRouteOpts();
    const app = Fastify();
    await app.register(tasksRoutes, opts);
    await app.ready();

    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const started = new Promise<void>((r) => { entered = r; });
    const holding = gate.withThreadLock(id, async () => {
      entered();
      await hold;
    });
    await started;

    let restoreReachedGate!: () => void;
    const reachedGate = new Promise<void>((r) => { restoreReachedGate = r; });
    const originalWithActive = gate.withActive.bind(gate);
    gate.withActive = ((threadId: number, work: () => unknown) => {
      restoreReachedGate();
      return originalWithActive(threadId, work);
    }) as ThreadGate['withActive'];
    const restore = app.inject({ method: 'POST', url: `/api/tasks/${id}/restore` });
    await reachedGate;
    release();
    await holding;
    const res = await restore;

    expect(res.statusCode).toBe(200);
    expect(restoreMock).toHaveBeenCalledWith(
      expect.objectContaining({ id, status: 'archived' }),
      expect.anything(),
      { threadGateHeld: true },
    );
  });
});

describe('denying a restore approval tidies active children under the archived parent (real DB and archive service)', () => {
  function seedPendingRestoreRoot(withActiveChild: boolean): { root: number; child: number | null } {
    const root = createTask('root');
    const child = withActiveChild ? createTask('child', root) : null;
    const rootRun = taskRepo.startRun(root, { unitId: null, serverName: 'srv' });
    taskRepo.updateStatus(rootRun, 'archived');
    expect(taskRepo.recordExecutionGateBlock(rootRun, { pendingOperation: 'restore', priorStatus: 'archived', manifestHash: 'h' })).toBe(true);
    if (child !== null) {
      const childRun = seedActive(child);
      taskRepo.updateRun(childRun, { tmuxWindow: 'wc' });
      addPrimaryWindow(child, 'wc');
    }
    return { root, child };
  }

  function approvalDeps(): Parameters<typeof decideExecutionApproval>[0] {
    return {
      taskRepo,
      logRepo: logRepo as unknown as IExecutionLogRepository,
      unitRepo: {},
      projectRepo: { findById: vi.fn(() => projectDetail()) },
      projectServerRepo: { find: vi.fn(() => projectServer()), findByProject: vi.fn(() => [projectServer()]) },
      serverRepo: { findByName: vi.fn(() => serverConfig()) },
      projectSecretRepo: { findByProject: vi.fn(() => []) },
      unitTypeLoader: {},
      sidekickLoader: {},
      windowRepo,
      respawnService: {},
      executeTaskUseCase: { stopByTaskId, events },
      taskRestoreService: { restore: restoreMock },
      threadArchiveService: archiveService,
      auditLog,
      transportFactory: {},
    } as unknown as Parameters<typeof decideExecutionApproval>[0];
  }

  it('archives and cleans up an active child left under the archived parent', async () => {
    const { root, child } = seedPendingRestoreRoot(true);
    expect(threadRepo.find(child!)?.archivedAt).toBeNull();

    const outcome = await decideExecutionApproval(
      approvalDeps(),
      { taskId: root, unitId: 7, approved: false, answerId: null },
      { error: vi.fn(), warn: vi.fn() },
    );

    expect(outcome).toEqual({ status: 200, body: { ok: true } });
    expect(taskRepo.findById(root)).toMatchObject({ status: 'archived', pendingOperation: null });
    expect(archivedAt(root)).not.toBeNull();
    expect(threadRepo.find(child!)).toMatchObject({ archivedWithParent: true });
    expect(threadRepo.find(child!)?.archivedAt).not.toBeNull();
    expect(taskRepo.findById(child!)).toMatchObject({ status: 'archived' });
    expect(stopByTaskId).toHaveBeenCalledWith(child);
    expect(closeWindow).toHaveBeenCalled();
    expect(windowRepo.findByTask(child!)).toHaveLength(0);
  });

  it('does nothing more when the archived parent has no active child', async () => {
    const { root } = seedPendingRestoreRoot(false);

    const outcome = await decideExecutionApproval(
      approvalDeps(),
      { taskId: root, unitId: 7, approved: false, answerId: null },
      { error: vi.fn(), warn: vi.fn() },
    );

    expect(outcome).toEqual({ status: 200, body: { ok: true } });
    expect(taskRepo.findById(root)).toMatchObject({ status: 'archived', pendingOperation: null });
    expect(archivedAt(root)).not.toBeNull();
    expect(stopByTaskId).not.toHaveBeenCalled();
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it('tidies the conversations that came back while the restore waited', async () => {
    const { root } = seedPendingRestoreRoot(false);
    db.prepare("INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number) VALUES (?, 1, 'srv', 'claude', 'h', '/w', 'default', 1)").run(root);
    const close = vi.spyOn(NO_CONVERSATIONS, 'close').mockImplementation(async (threadId) => {
      db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE task_id = ?").run(threadId);
    });

    const outcome = await decideExecutionApproval(approvalDeps(), { taskId: root, unitId: 7, approved: false, answerId: null }, { error: vi.fn(), warn: vi.fn() });

    expect(outcome.status).toBe(200);
    expect(close).toHaveBeenCalledWith(root, { endConversations: false });
  });

  it('keeps the denial as failed and says cleanup is pending when cleanup fails, and archiving again finishes it', async () => {
    const { root, child } = seedPendingRestoreRoot(true);
    closeWindow.mockRejectedValueOnce(new MuxDriverUnavailableError('tmux', 'daemon_unreachable'));

    const outcome = await decideExecutionApproval(
      approvalDeps(),
      { taskId: root, unitId: 7, approved: false, answerId: null },
      { error: vi.fn(), warn: vi.fn() },
    );

    expect(outcome.status).toBe(500);
    expect(outcome.body).toMatchObject({ code: 'cleanup_pending', denied: true, cleanupPending: true });
    expect(String(outcome.body.error)).toContain('Archive the task again');
    expect(taskRepo.findById(root)).toMatchObject({ status: 'failed', pendingOperation: null });
    expect(archivedAt(root)).toBeNull();
    expect(threadRepo.find(child!)?.archivedAt).toBeNull();
    expect(taskRepo.findById(child!)?.status).not.toBe('archived');

    await archiveService.archive(root, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(taskRepo.findById(root)).toMatchObject({ status: 'archived', pendingOperation: null });
    expect(archivedAt(root)).not.toBeNull();
    expect(threadRepo.find(child!)).toMatchObject({ archivedWithParent: true });
    expect(threadRepo.find(child!)?.archivedAt).not.toBeNull();
    expect(taskRepo.findById(child!)?.status).toBe('archived');
    expect(windowRepo.findByTask(child!)).toHaveLength(0);
  });
});

describe('the task routes and the conversations of a thread (real DB)', () => {
  const conversation = (taskId: number): void => {
    db.prepare("INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number) VALUES (?, 1, 'srv', 'claude', 'h', '/w', 'default', 1)").run(taskId);
  };

  async function buildApp(principal: Principal = OPERATOR_PRINCIPAL): Promise<FastifyInstance> {
    const app = Fastify();
    app.setErrorHandler((err, _request, reply) => {
      const mapped = mapAppError(err);
      return mapped ? reply.status(mapped.status).send(mapped.body) : reply.send(err);
    });
    app.addHook('onRequest', async (request) => { request.principal = principal; });
    await app.register(tasksRoutes, makeRouteOpts());
    await app.ready();
    return app;
  }

  it('PUT refuses to only mark a task with open conversations as archived', async () => {
    const id = createTask();
    seedActive(id);
    conversation(id);
    const app = await buildApp();

    const res = await app.inject({ method: 'PUT', url: `/api/tasks/${id}`, payload: { status: 'archived' } });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'has_open_conversations' });
    expect(archivedAt(id)).toBeNull();
    await app.close();
  });

  it('answers with what is at work, and goes through with endConversations', async () => {
    const at = { number: 3, title: 'chat', running: ['responding'] };
    const assertIdle = vi.spyOn(NO_CONVERSATIONS, 'assertIdle').mockImplementation(() => {
      throw new SessionError(409, 'conversations_active', 'at work', { conversations: [at] });
    });
    const id = createTask();
    const app = await buildApp();

    const refused = await app.inject({ method: 'POST', url: `/api/tasks/${id}/archive` });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'at work', code: 'conversations_active', conversations: [at] });
    expect(archivedAt(id)).toBeNull();

    const done = await app.inject({ method: 'POST', url: `/api/tasks/${id}/archive`, payload: { endConversations: true } });
    expect(done.statusCode).toBe(200);
    expect(assertIdle).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('does not let a task key archive a task that has conversations', async () => {
    const id = createTask();
    conversation(id);
    const app = await buildApp({ class: 'task', id });

    const res = await app.inject({ method: 'POST', url: `/api/tasks/${id}/archive` });

    expect(res.statusCode).toBe(403);
    expect(archivedAt(id)).toBeNull();
    await app.close();
  });
});

describe('restoring a thread whose run is the new execution system\'s (real DB)', () => {
  /** Archived with its conversation; the run is of the other engine. */
  async function stepsThread(parentId: number | null = null): Promise<number> {
    const id = createTask('steps', parentId);
    const run = taskRepo.startRun(id, { unitId: null, serverName: 'srv' });
    taskRepo.updateRun(run, { status: 'in_progress' });
    db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);
    taskRepo.updateRun(taskRepo.currentRun(id), { status: 'archived' });
    db.prepare("INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, archived_at, archived_with_thread) VALUES (?, 1, 'srv', 'claude', 'h' || ?, '/w', 'default', ?, datetime('now'), 1)").run(id, id, id);
    return id;
  }

  const conversationArchived = (taskId: number): boolean => db.prepare('SELECT archived_at FROM sessions WHERE task_id = ?').pluck().get(taskId) !== null;
  const runStatus = (taskId: number): unknown => db.prepare('SELECT status FROM runs WHERE task_id = ?').pluck().get(taskId);

  it('takes the mark off the thread and its subthread, brings the conversations back and leaves the runs', async () => {
    const root = await stepsThread();
    db.prepare('UPDATE tasks SET archived_at = NULL WHERE id = ?').run(root);
    db.prepare("UPDATE sessions SET archived_at = datetime('now'), archived_with_thread = 1 WHERE task_id = ?").run(root);
    const child = await stepsThread(root);
    db.prepare('UPDATE tasks SET archived_with_parent = 1 WHERE id = ?').run(child);
    db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(root);

    await archiveService.unarchive(root);

    expect([root, child].map(archivedAt)).toEqual([null, null]);
    expect([root, child].map(conversationArchived)).toEqual([false, false]);
    expect([root, child].map(runStatus)).toEqual(['archived', 'archived']);
  });

  it('is not marked archived again when the next run is made, which does not take over the archived status', async () => {
    const id = await stepsThread();
    await archiveService.unarchive(id);

    taskRepo.prepareRun(id);

    expect(archivedAt(id)).toBeNull();
    expect(taskRepo.findById(id)?.status).toBe('open');
    expect(conversationArchived(id)).toBe(false);
  });

  it('does the same when the status is written', async () => {
    const id = await stepsThread();
    const app = Fastify();
    app.addHook('onRequest', async (request) => { request.principal = OPERATOR_PRINCIPAL; });
    await app.register(tasksRoutes, makeRouteOpts());

    const res = await app.inject({ method: 'PUT', url: `/api/tasks/${id}`, payload: { status: 'open' } });

    expect(res.statusCode).toBe(200);
    expect(archivedAt(id)).toBeNull();
    expect(conversationArchived(id)).toBe(false);
    expect(runStatus(id)).toBe('archived');
    await app.close();
  });
});
