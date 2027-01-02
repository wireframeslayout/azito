import { EventEmitter } from 'events';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { KeyedMutex } from '../../../shared/keyedMutex';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import { ThreadGate } from '../../threads/ThreadGate';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { WindowRespawnService } from '../../windows/WindowRespawnService';
import { SqliteTaskRepository } from '../SqliteTaskRepository';
import { SqliteExecutionLogRepository } from '../SqliteExecutionLogRepository';
import tasksRoutes, { type TasksRouteOptions } from '../routes';
import unitsRoutes, { type UnitsRouteOptions } from '../../units/routes';
import { SqliteTaskTokenRepository } from '../tokens/SqliteTaskTokenRepository';
import { TaskCleanupService, type TaskCleanupDeps } from '../TaskCleanupService';
import { TaskThreadRunCloser } from '../TaskThreadRunCloser';
import { TaskRestoreService, type TaskRestoreDeps } from '../TaskRestoreService';
import type { RunRef } from '../../runs/Run';
import type { IExecutionLogRepository } from '../ExecutionLog';
import { ExecuteTaskUseCase, type FollowUpOptions } from './ExecuteTaskUseCase';
import { OutdatedStartError } from './OutdatedStartError';
import { ExecutionGatePendingApprovalError } from './ExecutionGate';
import { RunReplacedError } from '../../../shared/runReplaced';
import { TuiWorkerRuntime, markWorkerPromptSubmission } from './runtime/TuiWorkerRuntime';
import { createFakeWorkerPane } from './runtime/fakeWorkerScreen';
import { NO_CONVERSATIONS } from '../testing/noConversations';
import { UNGUARDED_FOLDERS } from '../testing/unguardedFolders';

const PREP_RELEASED = 'prep released before start';
const LEGACY_SESSION = '11111111-1111-1111-1111-111111111111';
const noop = (): void => undefined;

type ClosePause = { enter: () => void; wait: Promise<void> };

interface World {
  taskRepo: SqliteTaskRepository;
  threadRepo: SqliteThreadRepository;
  windowRepo: SqliteWindowRepository;
  gate: ThreadGate;
  archiveService: ThreadArchiveService;
  executeUseCase: ExecuteTaskUseCase;
  restoreService: TaskRestoreService;
  respawnService: WindowRespawnService;
  logRepo: SqliteExecutionLogRepository;
  routeOptions: () => TasksRouteOptions;
  unitsRouteOptions: () => UnitsRouteOptions;
  transport: {
    run: ReturnType<typeof vi.fn>;
    entered: Promise<void>;
    release: () => void;
    released: () => boolean;
  };
  closeCalls: Array<{ released: boolean }>;
  /** The worktree service an execution makes and takes back worktrees with. */
  worktrees: { create: ReturnType<typeof vi.fn>; removeIfClean: ReturnType<typeof vi.fn> };
  setWorkerType: (workerType: string) => void;
  stopByTaskId: ReturnType<typeof vi.fn>;
  server: Record<string, unknown>;
  openWindow: ReturnType<typeof vi.fn>;
  listWorkspaces: ReturnType<typeof vi.fn>;
  muxDriver: {
    captureScreen: ReturnType<typeof vi.fn>;
    paneCommandByHandle: ReturnType<typeof vi.fn>;
  };
  setServerMissing: (name: string | null) => void;
  setDefaultUnitId: (unitId: number | null) => void;
  setClosePause: (pause: ClosePause) => void;
  createTask: (title: string, parentId?: number | null) => number;
  seedActive: (id: number, tmuxWindow: string, agentSessionId?: string) => RunRef;
  addPrimaryWindow: (taskId: number, tmuxWindow: string) => number;
  taskArchivedAt: (id: number) => string | null;
}

let db: SqliteDatabase;
let world: World;

function buildWorld(): World {
  const taskTokenRepo = new SqliteTaskTokenRepository(db);
  const taskRepo = new SqliteTaskRepository(db, taskTokenRepo);
  const threadRepo = new SqliteThreadRepository(db);
  const windowRepo = new SqliteWindowRepository(db);
  const gate = new ThreadGate(threadRepo, new KeyedMutex());

  let enteredResolve!: () => void;
  const entered = new Promise<void>((r) => { enteredResolve = r; });
  let releaseResolve!: () => void;
  const releasePromise = new Promise<void>((r) => { releaseResolve = r; });
  let released = false;
  const run = vi.fn(async () => {
    enteredResolve();
    await releasePromise;
    throw new Error(PREP_RELEASED);
  });
  const transport = {
    run,
    entered,
    release: () => { released = true; releaseResolve(); },
    released: () => released,
  };

  const closeCalls: Array<{ released: boolean }> = [];
  let closePause: ClosePause | null = null;
  const closeWindow = vi.fn(async () => {
    closeCalls.push({ released: released });
    if (closePause) {
      const pause = closePause;
      closePause = null;
      pause.enter();
      await pause.wait;
    }
    return { stdout: '', stderr: '', code: 0 };
  });
  const removeWorktree = vi.fn(async () => undefined);
  const stopByTaskId = vi.fn(() => false);
  const worktrees = {
    create: vi.fn(async (_dir: string, taskId: number) => ({ path: `/repo/.worktrees/g2-${taskId}`, branch: `task/g2-${taskId}-slug` })),
    removeIfClean: vi.fn(async () => null),
  };
  const logRepo = new SqliteExecutionLogRepository(db);
  const auditLog = { record: vi.fn() };
  const events = new EventEmitter();

  const server = {
    name: 'srv', type: 'local' as const, host: '', agentPort: null, agentToken: null, agentVersion: null,
    sshHost: null, hostProfile: null, sshHostFingerprint: null, defaultMux: 'tmux' as const, muxRuntime: 'system' as const,
    isolationIntent: false, isolationVerifiedAt: null, isolationReport: null, isolationCleanupReport: null, createdAt: '',
  };
  const server2 = { ...server, name: 'srv2' };
  const projectServer = {
    projectId: 1, serverName: 'srv', workingDirectory: '/repo', branch: null, tmuxSession: 'azito',
    inputPolicy: 'allow' as const, distributeCode: false, distributionRepositoryId: null,
  };
  const projectServer2 = {
    projectId: 1, serverName: 'srv2', workingDirectory: null, branch: null, tmuxSession: 'azito',
    inputPolicy: 'allow' as const, distributeCode: false, distributionRepositoryId: null,
  };
  const project = {
    id: 1, name: 'P', slug: 'p', description: null, repositoryUrl: null, defaultBranch: null,
    sidekickPrompt: null, icon: null, color: null, defaultUnitId: 10 as number | null, servers: [], repositories: [], windows: [],
    createdAt: '', updatedAt: '',
  };
  const unit = { id: 10, name: 'u', unitType: 'devops' };
  const files = { platform: 'linux' as const, realpath: vi.fn(async (p: string) => p) };
  const transportFactory = {
    getTransport: vi.fn(() => ({ run, files: () => files })),
    getFileOps: vi.fn(() => files),
    hostProfileFor: vi.fn(() => ({ platform: 'linux' as const, arch: 'x64' as const })),
    taskTempServer: vi.fn(async () => ({ type: 'local' as const })),
  };
  const projectServerRepo = {
    find: vi.fn((_projectId: number, serverName?: string) => (serverName === 'srv2' ? projectServer2 : projectServer)),
    findByProject: vi.fn(() => [projectServer, projectServer2]),
    findByServer: vi.fn(() => []),
  };
  const openWindow = vi.fn(async (srv: { name: string }, workspace: string) => ({
    ref: { kind: 'tmux' as const, workspace, window: `w-${srv.name}` },
    result: { stdout: '', stderr: '', code: 0 },
    windowName: `w-${srv.name}`,
  }));
  const resolvePane = vi.fn(async () => 'sess:1.1');
  const sendKeysToHandle = vi.fn(async () => {});
  const listWorkspaces = vi.fn(async (): Promise<Array<{ name: string; kind: 'tmux'; windows?: Array<{ name: string }> }>> => [{ name: 'azito', kind: 'tmux' }]);
  const prepareWorkspace = vi.fn(async () => {});
  const captureScreen = vi.fn(async () => ({ stdout: '', stderr: '', code: 0 }));
  const paneCommandByHandle = vi.fn(async (): Promise<string | null> => 'fakeagent');
  const muxDriver = {
    closeWindow, closePane: vi.fn(), listPanesByRef: vi.fn(async () => []),
    openWindow, resolvePane, sendKeysToHandle, listWorkspaces, prepareWorkspace, supportsPaneLabels: false,
    captureScreen, paneCommandByHandle,
  };
  const muxDriverRegistry = {
    resolve: vi.fn(() => muxDriver),
    supportedKinds: vi.fn(() => ['tmux']),
  };
  let missingServerName: string | null = null;
  const serverRepo = {
    findByName: vi.fn((name?: string) => {
      if (missingServerName !== null && name === missingServerName) return undefined;
      return name === 'srv2' ? server2 : server;
    }),
    findAll: vi.fn(() => [server, server2]),
    findMetaByNames: vi.fn(() => []),
  };
  const projectRepo = { findById: vi.fn(() => project) };
  const unitRepo = { findById: vi.fn(() => unit), findAll: vi.fn(() => [unit]) };
  const projectSecretRepo = { findByProject: vi.fn(() => []), findByProjectWithValues: vi.fn(() => []) };
  const unitTypeLoader = {
    get: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases: [] })),
    getOrThrow: vi.fn(() => ({ name: 'devops', label: 'DevOps', description: '', phases: [] })),
  };
  const sidekickLoader = {
    list: vi.fn(() => []),
    findByName: vi.fn(() => undefined),
    findDefaultForPhase: vi.fn(() => null),
  };
  const sessions = {
    launching: vi.fn(async (_req: unknown, work: (held: null) => Promise<unknown>) => work(null)),
    assert: vi.fn(),
  };
  const sessionStrategyFactory = {
    conversations: sessions,
    create: vi.fn(() => ({ supportsSession: false, conversationLogAgentType: null })),
  };
  const paneEnvService = {
    buildEnvForNewWindow: vi.fn(() => ({ env: {}, tokenId: 1 })),
    revokeGeneration: vi.fn(),
    revokeForDestroyedWindow: vi.fn(),
  };
  const taskTempFiles = new TaskTempFiles('/tmp', 'linux');

  const cleanupDeps: TaskCleanupDeps = {
    serverRepo: serverRepo as unknown as TaskCleanupDeps['serverRepo'],
    worktreeServiceFactory: { create: vi.fn(() => ({ remove: removeWorktree })) } as unknown as TaskCleanupDeps['worktreeServiceFactory'],
    transportFactory: transportFactory as unknown as TaskCleanupDeps['transportFactory'],
    projectServerRepo: projectServerRepo as unknown as TaskCleanupDeps['projectServerRepo'],
    projectRepo: projectRepo as unknown as TaskCleanupDeps['projectRepo'],
    muxDriverRegistry: muxDriverRegistry as unknown as TaskCleanupDeps['muxDriverRegistry'],
    windowRepo,
    logRepo: logRepo as unknown as IExecutionLogRepository,
    taskRepo: { stepsHold: () => null },
    taskTempFiles,
    folders: UNGUARDED_FOLDERS,
  };
  const cleanup = new TaskCleanupService(cleanupDeps);
  const closer = new TaskThreadRunCloser({
    stopStepRuns: async () => [],
    taskRepo,
    taskCleanupService: cleanup,
    executeTaskUseCase: { stopByTaskId, events } as unknown as ExecuteTaskUseCase,
    windowRepo,
    projectRepo: projectRepo as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]['projectRepo'],
    logRepo: logRepo as unknown as IExecutionLogRepository,
    auditLog: auditLog as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]['auditLog'],
    log: { warn: noop },
  });
  const archiveService = new ThreadArchiveService(threadRepo, closer, NO_CONVERSATIONS, gate);

  const executeUseCase = new ExecuteTaskUseCase(
    taskRepo,
    unitRepo as never,
    serverRepo as never,
    projectRepo as never,
    projectServerRepo as never,
    sidekickLoader as never,
    logRepo as never,
    { create: vi.fn(() => ({ remove: removeWorktree, ...worktrees })) } as never,
    { findPullRequestByBranch: vi.fn(async () => null) } as never,
    transportFactory as never,
    {} as never,
    { generateSlug: vi.fn(async () => 'slug') } as never,
    {} as never,
    windowRepo,
    sessionStrategyFactory as never,
    { sync: vi.fn(async () => {}) } as never,
    { supersedeRunning: vi.fn() } as never,
    { emitSignal: vi.fn(), subscribe: vi.fn(() => () => {}) } as never,
    { isConnected: vi.fn(() => false), isBoundConnected: vi.fn(() => false), sendCommand: vi.fn(async () => {}), clearExitMarker: vi.fn(), issueLaunch: vi.fn(() => undefined) } as never,
    unitTypeLoader as never,
    { check: vi.fn(async () => ({ ok: true, reasons: [], memAvailablePercent: null, loadPerCore: null, memAvailablePercentMin: 10, loadPerCoreMax: 2, skipped: null })) } as never,
    projectSecretRepo as never,
    events,
    paneEnvService as never,
    new KeyedMutex(),
    false,
    async () => [],
    null,
    null,
    null,
    muxDriverRegistry as never,
    { wake: vi.fn(), findRunningSession: vi.fn(async () => null) } as never,
    taskTempFiles,
    '',
    null,
    { claudeConfigDir: null, codexHome: null },
    { check: vi.fn(async () => ({ status: 'resume' })) } as never,
    gate,
    { assertStays: () => {} },
  );

  const restoreService = new TaskRestoreService({
    folders: UNGUARDED_FOLDERS,
    taskRepo,
    serverRepo,
    projectRepo,
    projectServerRepo,
    unitRepo,
    windowRepo,
    projectSecretRepo,
    muxDriverRegistry,
    worktreeServiceFactory: { create: vi.fn(() => ({ remove: removeWorktree })) },
    transportFactory,
    sessionStrategyFactory,
    contentExtractor: { generateSlug: vi.fn(async () => 'slug') },
    logRepo,
    unitTypeLoader,
    sidekickLoader,
    events,
    paneEnvService,
    serverIsolationMutex: new KeyedMutex(),
    scopedAuthEnabled: false,
    fetchDistributionService: null,
    distributionStateRepo: null,
    hubGitIdentity: null,
    threadGate: gate,
  } as unknown as TaskRestoreDeps);

  const respawnService = new WindowRespawnService(
    windowRepo,
    muxDriverRegistry as never,
    sessionStrategyFactory as never,
    taskRepo,
    unitRepo as never,
    { issueLaunch: vi.fn(() => undefined), clearExitMarker: vi.fn(), isBoundConnected: vi.fn(() => false), isConnected: vi.fn(() => false), sendCommand: vi.fn(async () => {}) } as never,
    projectServerRepo as never,
    projectRepo as never,
    transportFactory as never,
    logRepo as never,
    unitTypeLoader as never,
    sidekickLoader as never,
    serverRepo as never,
    projectSecretRepo as never,
    events,
    paneEnvService as never,
    new KeyedMutex(),
    false,
    () => ({}),
    '',
    { exists: vi.fn(async () => true) } as never,
    { check: vi.fn(async () => ({ status: 'resume' })) } as never,
    gate, UNGUARDED_FOLDERS,
    undefined,
    async () => {},
  );

  function createTask(title: string, parentId: number | null = null): number {
    const thread = threadRepo.create({ title, projectId: 1, parentId });
    taskRepo.update(thread.id, { serverName: 'srv', inputTrust: 'trusted' });
    return thread.id;
  }

  function seedActive(id: number, tmuxWindow: string, agentSessionId?: string): RunRef {
    const runRef = taskRepo.startRun(id, { unitId: 10, serverName: 'srv' });
    taskRepo.updateRun(runRef, {
      status: 'in_progress',
      tmuxWindow,
      ...(agentSessionId ? { agentSessionId } : {}),
    });
    return runRef;
  }

  function addPrimaryWindow(taskId: number, tmuxWindow: string): number {
    return windowRepo.add({
      ownerType: 'task', projectId: 1, taskId, serverName: 'srv', tmuxTarget: `azito:${tmuxWindow}`,
      label: tmuxWindow, isPrimary: true, windowType: 'agent', workerType: 'claude', workerModel: null,
      agentSessionId: null, launchCommand: null, workingDirectory: null, paneLayout: null, sleeping: false,
    });
  }

  function taskArchivedAt(id: number): string | null {
    const row = db.prepare('SELECT archived_at FROM tasks WHERE id = ?').get(id) as { archived_at: string | null };
    return row.archived_at;
  }

  return {
    taskRepo, threadRepo, windowRepo, gate, archiveService, executeUseCase, restoreService, respawnService,
    logRepo,
    routeOptions: () => ({
      taskTempFiles,
      taskCleanupService: cleanup,
      taskRepo,
      muxDriverRegistry,
      projectRepo,
      projectServerRepo,
      logRepo,
      executeTaskUseCase: executeUseCase,
      unitRepo,
      serverRepo,
      worktreeServiceFactory: { create: vi.fn(() => ({ remove: removeWorktree })) },
      transportFactory,
      windowRepo,
      respawnService,
      taskRestoreService: restoreService,
      unitTypeLoader,
      sidekickLoader,
      projectSecretRepo,
      auditLogService: auditLog,
      originationService: { create: vi.fn(() => 1) },
      taskTokenRepo,
      destroyPrimaryTaskWindow: vi.fn(async () => ({ success: true, alreadyGone: true, result: { stdout: '', stderr: '', code: 0 } })),
      scopedAuthEnabled: false,
      threadArchiveService: archiveService,
      threadGate: gate,
    }) as unknown as TasksRouteOptions,
    unitsRouteOptions: () => ({
      unitRepo,
      taskRepo,
      logRepo,
      executeTaskUseCase: executeUseCase,
      projectRepo,
      projectServerRepo,
      serverRepo,
      sidekickLoader,
      unitTypeLoader,
      muxDriverRegistry,
    }) as unknown as UnitsRouteOptions,
    transport, closeCalls, worktrees, stopByTaskId, server,
    setWorkerType: (workerType) => { Object.assign(unit, { workerType, workerRuntime: 'tui' }); }, openWindow, listWorkspaces, muxDriver,
    setServerMissing: (name) => { missingServerName = name; },
    setDefaultUnitId: (unitId) => { project.defaultUnitId = unitId; },
    setClosePause: (pause) => { closePause = pause; },
    createTask, seedActive, addPrimaryWindow, taskArchivedAt,
  };
}

interface Entry {
  name: string;
  /** True when the real entry is restoring, which starts from an archived task. */
  startsArchived: boolean;
  call: (w: World, targetId: number, run: RunRef) => Promise<unknown>;
}

const entries: Entry[] = [
  { name: 'ExecuteTaskUseCase.execute', startsArchived: false, call: (w, id) => w.executeUseCase.execute(10, id) },
  { name: 'ExecuteTaskUseCase.followUp', startsArchived: false, call: (w, id) => w.executeUseCase.followUp(10, id, 'continue') },
  { name: 'ExecuteTaskUseCase.resumeStateMachine', startsArchived: false, call: (w, _id, run) => w.executeUseCase.resumeStateMachine(10, run) },
  { name: 'TaskRestoreService.restore', startsArchived: true, call: (w, id) => w.restoreService.restore(w.taskRepo.findById(id)!, { warn: noop }) },
  { name: 'WindowRespawnService.respawn', startsArchived: false, call: (w, id) => { const win = w.windowRepo.findByTask(id)[0]; return w.respawnService.respawn(win.id, w.server as never); } },
  { name: 'WindowRespawnService.resumeLegacySession', startsArchived: false, call: (w, id) => w.respawnService.resumeLegacySession(id, w.server as never) },
];

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', NULL)").run();
  db.prepare("INSERT INTO servers (name, type) VALUES ('srv', 'local')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (10, 'u')").run();
  world = buildWorld();
  vi.spyOn(console, 'warn').mockImplementation(noop);
  vi.spyOn(console, 'error').mockImplementation(noop);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

async function microtasks(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe.each(entries.map((entry) => [entry.name, entry] as const))('six entry points: %s', (_name, entry) => {
  describe.each(['self', 'parent'] as const)('archiving %s during preparation', (subject) => {
    it('makes the archive wait for preparation, then leaves nothing running and nothing active', async () => {
      let target: number;
      let root: number;
      let child: number | null = null;
      const activeIds: number[] = [];
      if (subject === 'self') {
        root = world.createTask('root');
        target = root;
      } else {
        root = world.createTask('root');
        child = world.createTask('child', root);
        target = child;
      }

      let run: RunRef;
      if (entry.startsArchived) {
        run = world.seedActive(target, `w${target}`);
        world.taskRepo.updateStatus(run, 'archived');
      } else {
        run = world.seedActive(target, `w${target}`, entry.name.endsWith('resumeLegacySession') ? LEGACY_SESSION : undefined);
        world.addPrimaryWindow(target, `w${target}`);
        activeIds.push(target);
      }
      if (subject === 'parent') {
        const rootRun = world.seedActive(root, `w${root}`);
        world.addPrimaryWindow(root, `w${root}`);
        activeIds.push(root);
        void rootRun;
      }

      const call = entry.call(world, target, run);
      const entryResult = call.then(() => 'resolved', (err: unknown) => err);
      await world.transport.entered;

      let archiveCompleted = false;
      const archiving = world.archiveService.archive(root, OPERATOR_PRINCIPAL, { endConversations: false });
      const archiveResult = archiving.then(() => { archiveCompleted = true; });
      await microtasks();

      expect(archiveCompleted).toBe(false);
      if (activeIds.includes(target)) {
        expect(world.stopByTaskId).not.toHaveBeenCalledWith(target);
      }

      world.transport.release();
      const outcome = await entryResult;
      expect(outcome).toBeInstanceOf(Error);
      expect((outcome as Error).message).toBe(PREP_RELEASED);
      await archiveResult;

      expect(world.transport.run).toHaveBeenCalledTimes(1);
      expect(world.taskArchivedAt(root)).not.toBeNull();
      expect(world.taskRepo.findById(root)?.status).toBe('archived');
      if (child !== null) {
        expect(world.taskArchivedAt(child)).not.toBeNull();
        expect(world.taskRepo.findById(child)?.status).toBe('archived');
      }
      expect(world.threadRepo.list({ parentId: root, archived: false })).toEqual([]);
      for (const id of activeIds) {
        expect(world.stopByTaskId).toHaveBeenCalledWith(id);
        expect(world.windowRepo.findByTask(id)).toHaveLength(0);
      }
      expect(world.windowRepo.findByTask(root)).toHaveLength(0);
      if (child !== null) expect(world.windowRepo.findByTask(child)).toHaveLength(0);
      for (const call of world.closeCalls) expect(call.released).toBe(true);
    });
  });

  describe.each(['self', 'parent'] as const)('archiving %s before the entry takes the lock', (subject) => {
    it('does not start the operation and leaves the thread archived', async () => {
      let target: number;
      let root: number;
      if (subject === 'self') {
        root = world.createTask('root');
        target = root;
      } else {
        root = world.createTask('root');
        const child = world.createTask('child', root);
        target = child;
      }
      const targetRun = world.seedActive(target, `w${target}`, entry.name.endsWith('resumeLegacySession') ? LEGACY_SESSION : undefined);
      world.addPrimaryWindow(target, `w${target}`);
      if (subject === 'parent') {
        world.seedActive(root, `w${root}`);
        world.addPrimaryWindow(root, `w${root}`);
      }

      let closeEntered!: () => void;
      const entered = new Promise<void>((r) => { closeEntered = r; });
      let continueClose!: () => void;
      const wait = new Promise<void>((r) => { continueClose = r; });
      world.setClosePause({ enter: closeEntered, wait });

      const archiving = world.archiveService.archive(root, OPERATOR_PRINCIPAL, { endConversations: false });
      await entered;

      const result = entry.call(world, target, targetRun).then(() => 'resolved', (err: unknown) => err);
      await microtasks();
      expect(world.transport.run).not.toHaveBeenCalled();

      continueClose();
      await archiving;
      const outcome = await result;

      expect(outcome).toMatchObject({ code: subject === 'self' ? 'thread_archived' : 'parent_archived' });
      expect(world.transport.run).not.toHaveBeenCalled();
      expect(world.taskArchivedAt(target)).not.toBeNull();
      expect(world.taskRepo.findById(target)?.status).toBe('archived');
      expect(world.taskRepo.findById(root)?.status).toBe('archived');
      expect(world.windowRepo.findByTask(target)).toHaveLength(0);
    });
  });
});

it('does not resume a run that a later one replaced while the resume waited', async () => {
  const id = world.createTask('t');
  const run = world.seedActive(id, 'w1');
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();
  const resuming = world.executeUseCase.resumeStateMachine(10, run);
  const later = world.taskRepo.startRun(id, { unitId: null, serverName: 'srv' });
  const before = world.taskRepo.findByRun(later);
  release();
  await holding;
  await resuming;

  expect(vi.mocked(console.warn).mock.calls.flat().join('\n')).toContain(`run ${run.runId} of task ${id} is not resumed: it was replaced`);
  expect(world.taskRepo.findByRun(later)).toEqual(before);
});

function questionRun(id: number): RunRef {
  world.taskRepo.update(id, { baseBranch: 'main' });
  const run = world.seedActive(id, `w${id}`);
  world.taskRepo.updateStatus(run, 'waiting_input');
  world.taskRepo.updateRun(run, { pendingQuestions: JSON.stringify([{ text: 'Which?', type: 'text' }]) });
  return run;
}

function answerOptions(
  run: RunRef,
  label: string,
  order: string[],
  transitioned = vi.fn(),
  started = vi.fn(),
) {
  return {
    answersQuestion: true,
    expected: { run, statuses: ['waiting_input', 'review'] as Array<'waiting_input' | 'review'> },
    transition: (_task: unknown, currentRun: RunRef) => {
      transitioned(label);
      order.push(`${label}:transition`);
      world.taskRepo.updateRun(currentRun, { pendingQuestions: null });
      world.logRepo.append(currentRun, 10, 'status_change', { status: 'answers_submitted', answers: [{ index: 0, value: label }] });
    },
    onStarted: () => {
      started(label);
      order.push(`${label}:started`);
    },
  };
}

function answersSubmitted(taskId: number): number {
  return world.logRepo.findByTask(taskId).filter((entry) => entry.content.includes('answers_submitted')).length;
}

it('starts and records only one of two answers that waited together on the thread lock', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const order: string[] = [];
  const first = world.executeUseCase.followUp(10, id, 'first', answerOptions(run, 'first', order))
    .then(() => 'resolved', (err: unknown) => err);
  const second = world.executeUseCase.followUp(10, id, 'second', answerOptions(run, 'second', order))
    .then(() => 'resolved', (err: unknown) => err);
  await microtasks();
  release();
  await holding;
  const [firstOutcome, secondOutcome] = await Promise.all([first, second]);

  expect(secondOutcome).toBeInstanceOf(OutdatedStartError);
  expect(firstOutcome).toBeInstanceOf(Error);
  expect(order).toEqual(['first:transition', 'first:started']);
  expect(answersSubmitted(id)).toBe(1);
  expect(world.taskRepo.findById(id)?.status).toBe('waiting_input');
});

it('answers one of two concurrent HTTP answers and rejects the other as answer_outdated', async () => {
  const id = world.createTask('t');
  questionRun(id);
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();
  stubFollowUpRuntime(async () => {});

  const payload = { answers: [{ index: 0, value: 'Option A' }] };
  const first = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload });
  const second = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload });
  const outsideGateLogs = (): number => world.logRepo.findByTask(id)
    .filter((entry) => entry.type === 'command' && entry.content.includes('execution_policy_degraded')).length;
  for (let i = 0; i < 200 && outsideGateLogs() < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(outsideGateLogs()).toBeGreaterThanOrEqual(2);

  release();
  await holding;
  const [firstResponse, secondResponse] = await Promise.all([first, second]);
  const responses = [firstResponse, secondResponse];
  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  const rejected = responses.find((response) => response.statusCode === 409)!;
  expect(rejected.json()).toMatchObject({ code: 'answer_outdated' });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(answersSubmitted(id)).toBe(1);
  expect(world.taskRepo.findById(id)?.pendingQuestions).toBeNull();
  await app.close();
});

it('sends a waited-on answer to no run when a later run started while it waited', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const order: string[] = [];
  const transitioned = vi.fn();
  const started = vi.fn();
  const waiting = world.executeUseCase.followUp(10, id, 'old answer', answerOptions(run, 'old', order, transitioned, started))
    .then(() => 'resolved', (err: unknown) => err);
  await microtasks();
  const later = world.taskRepo.startRun(id, { unitId: 10, serverName: 'srv' });
  world.taskRepo.updateRun(later, { status: 'in_progress', tmuxWindow: 'w-later' });
  release();
  await holding;
  const outcome = await waiting;

  expect(outcome).toBeInstanceOf(OutdatedStartError);
  expect(transitioned).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
  expect(order).toEqual([]);
  expect(answersSubmitted(id)).toBe(0);
  expect(world.taskRepo.currentRun(id).runId).toBe(later.runId);
  expect(world.taskRepo.findById(id)?.status).toBe('in_progress');
});

it('marks the answer record and in_progress before telling the caller it started', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  const seen: string[] = [];
  let atStart: { status: string; questions: string | null; logs: number } | null = null;

  await world.executeUseCase.followUp(10, id, 'answer', {
    answersQuestion: true,
    expected: { run, statuses: ['waiting_input', 'review'] },
    transition: (_task, currentRun) => {
      seen.push('transition');
      world.taskRepo.updateRun(currentRun, { pendingQuestions: null });
      world.logRepo.append(currentRun, 10, 'status_change', { status: 'answers_submitted', answers: [{ index: 0, value: 'A' }] });
    },
    onStarted: () => {
      seen.push('started');
      const current = world.taskRepo.findById(id)!;
      atStart = { status: current.status, questions: current.pendingQuestions, logs: answersSubmitted(id) };
    },
  }).catch(() => undefined);

  expect(seen).toEqual(['transition', 'started']);
  expect(atStart).toEqual({ status: 'in_progress', questions: null, logs: 1 });
});

it('keeps the pending approval and the gate state in agreement when the input becomes untrusted while the answer waited', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const order: string[] = [];
  const transitioned = vi.fn();
  const started = vi.fn();
  const waiting = world.executeUseCase.followUp(10, id, 'answer', answerOptions(run, 'answer', order, transitioned, started))
    .then(() => 'resolved', (err: unknown) => err);
  await microtasks();
  world.taskRepo.update(id, { inputTrust: 'untrusted', source: 'github' });
  release();
  await holding;
  const outcome = await waiting;

  expect(outcome).toBeInstanceOf(ExecutionGatePendingApprovalError);
  expect(transitioned).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
  expect(answersSubmitted(id)).toBe(0);
  const task = world.taskRepo.findById(id)!;
  expect(task).toMatchObject({ status: 'pending_approval', pendingOperation: 'follow_up', inputTrust: 'untrusted' });
  expect(task.pendingOperationPriorStatus).toBe('waiting_input');
  expect(task.pendingQuestions).not.toBeNull();
});

it('does not restore when a new run starts while the restore waits, and leaves the new window alone', async () => {
  const id = world.createTask('t');
  world.taskRepo.update(id, { baseBranch: 'main' });
  const oldRun = world.seedActive(id, 'w-old');
  world.taskRepo.updateStatus(oldRun, 'archived');
  expect(world.taskArchivedAt(id)).not.toBeNull();
  const task = world.taskRepo.findById(id)!;

  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();
  const restoring = world.restoreService.restore(task, { warn: noop })
    .then(() => 'resolved', (err: unknown) => err);
  await microtasks();

  const later = world.seedActive(id, 'w-new');
  world.addPrimaryWindow(id, 'w-new');
  const windowsBefore = world.windowRepo.findByTask(id);
  expect(windowsBefore).toHaveLength(1);
  release();
  await holding;
  const outcome = await restoring;

  expect(outcome).toBeInstanceOf(RunReplacedError);
  expect(world.taskRepo.findById(id)?.status).toBe('in_progress');
  expect(world.taskRepo.currentRun(id).runId).toBe(later.runId);
  expect(world.windowRepo.findByTask(id)).toEqual(windowsBefore);
  expect(world.closeCalls).toEqual([]);
});

it('takes the new lock key when the parent disappears while a child waits, and does not overlap the archive', async () => {
  const root = world.createTask('root');
  const child = world.createTask('child', root);
  world.taskRepo.update(child, { baseBranch: 'main' });
  world.seedActive(child, 'wc');
  world.addPrimaryWindow(child, 'wc');

  let releaseRoot!: () => void;
  const holdingRoot = world.gate.withActive(root, () => new Promise<void>((r) => { releaseRoot = r; }));
  await microtasks();

  let followUpSettled = false;
  const followUpDone = world.executeUseCase.followUp(10, child, 'continue')
    .then(() => 'resolved', (err: unknown) => { followUpSettled = true; return err; });
  world.taskRepo.delete(root);
  expect(world.threadRepo.find(child)?.parentId).toBeNull();

  let closeEntered!: () => void;
  const entered = new Promise<void>((r) => { closeEntered = r; });
  let continueClose!: () => void;
  const wait = new Promise<void>((r) => { continueClose = r; });
  world.setClosePause({ enter: closeEntered, wait });
  const archiving = world.archiveService.archive(child, OPERATOR_PRINCIPAL, { endConversations: false });
  await entered;

  releaseRoot();
  await holdingRoot;
  await microtasks();
  expect(followUpSettled).toBe(false);
  expect(world.transport.run).not.toHaveBeenCalled();

  continueClose();
  await archiving;
  const outcome = await followUpDone;

  expect(followUpSettled).toBe(true);
  expect(outcome).toMatchObject({ code: 'thread_archived' });
  expect(world.transport.run).not.toHaveBeenCalled();
  expect(world.taskRepo.findById(child)?.status).toBe('archived');
  expect(world.taskArchivedAt(child)).not.toBeNull();
});

function planReviewRun(id: number, planMarkdown: string): RunRef {
  world.taskRepo.update(id, { baseBranch: 'main' });
  const run = world.seedActive(id, `w${id}`);
  world.taskRepo.updateStatus(run, 'phase_review');
  world.taskRepo.updateRun(run, { planMarkdown });
  return run;
}

function degradedLogs(taskId: number): number {
  return world.logRepo.findByTask(taskId)
    .filter((entry) => entry.type === 'command' && entry.content.includes('execution_policy_degraded')).length;
}

function logsContaining(taskId: number, text: string): number {
  return world.logRepo.findByTask(taskId).filter((entry) => entry.content.includes(text)).length;
}

async function waitForDegradedLogs(taskId: number, count: number): Promise<void> {
  for (let i = 0; i < 200 && degradedLogs(taskId) < count; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(degradedLogs(taskId)).toBeGreaterThanOrEqual(count);
}

it('restores with the server the task names when it was changed while the restore waited', async () => {
  const id = world.createTask('t');
  world.taskRepo.update(id, { baseBranch: 'main' });
  const oldRun = world.seedActive(id, 'w-old');
  world.taskRepo.updateStatus(oldRun, 'archived');
  const task = world.taskRepo.findById(id)!;
  db.prepare("INSERT INTO servers (name, type) VALUES ('srv2', 'local')").run();

  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();
  const restoring = world.restoreService.restore(task, { warn: noop });
  await microtasks();
  world.taskRepo.update(id, { serverName: 'srv2' });
  release();
  await holding;
  await restoring;

  const windows = world.windowRepo.findByTask(id);
  expect(windows).toHaveLength(1);
  expect(windows[0].serverName).toBe('srv2');
  expect(world.taskRepo.findById(id)?.status).toBe('open');
  expect(world.logRepo.findByTask(id).filter((entry) => entry.type === 'command' && entry.content.includes('execution_policy_degraded')).length).toBeGreaterThan(0);
});

it('refuses an answer as outdated when the questions changed while it waited, and changes nothing', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  const changedQuestions = JSON.stringify([{ text: 'Another question?', type: 'text' }]);
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const answering = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  await waitForDegradedLogs(id, 1);
  world.taskRepo.updateRun(run, { pendingQuestions: changedQuestions });
  release();
  await holding;
  const res = await answering;

  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ code: 'answer_outdated' });
  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('waiting_input');
  expect(task.pendingQuestions).toBe(changedQuestions);
  expect(answersSubmitted(id)).toBe(0);
  const comments = world.logRepo.findByTask(id).filter((entry) => entry.type === 'user_comment');
  expect(comments).toHaveLength(1);
  expect(comments[0].content).toContain('Option A');
  await app.close();
});

it('answers 404 when the task was deleted while the answer waited', async () => {
  const id = world.createTask('t');
  questionRun(id);
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const answering = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  await waitForDegradedLogs(id, 1);
  world.taskRepo.delete(id);
  release();
  await holding;
  const res = await answering;

  expect(res.statusCode).toBe(404);
  expect(res.json()).toEqual({ error: 'Task not found' });
  expect(world.taskRepo.findById(id)).toBeNull();
  await app.close();
});

it('answers 404 when the task was deleted while the plan approval waited', async () => {
  const id = world.createTask('t');
  const run = planReviewRun(id, 'plan A');
  const app = Fastify();
  await app.register(unitsRoutes, world.unitsRouteOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const approving = app.inject({ method: 'POST', url: '/api/units/10/approve-plan', payload: { taskId: id, approved: true } });
  await waitForDegradedLogs(id, 1);
  world.taskRepo.delete(id);
  release();
  await holding;
  const res = await approving;

  expect(res.statusCode).toBe(404);
  expect(res.json()).toEqual({ error: 'Task not found' });
  expect(world.taskRepo.findById(id)).toBeNull();
  expect(logsContaining(id, 'plan_approved')).toBe(0);
  expect(run.taskId).toBe(id);
  await app.close();
});

it('refuses a plan approval as outdated when the plan changed while it waited, and changes nothing', async () => {
  const id = world.createTask('t');
  const run = planReviewRun(id, 'plan A');
  const app = Fastify();
  await app.register(unitsRoutes, world.unitsRouteOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const approving = app.inject({ method: 'POST', url: '/api/units/10/approve-plan', payload: { taskId: id, approved: true, feedback: 'one more thing' } });
  await waitForDegradedLogs(id, 1);
  world.taskRepo.updateRun(run, { planMarkdown: 'plan B' });
  release();
  await holding;
  const res = await approving;

  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ code: 'plan_outdated' });
  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('phase_review');
  expect(task.planMarkdown).toBe('plan B');
  expect(logsContaining(id, 'plan_approved')).toBe(0);
  expect(world.logRepo.findByTask(id).filter((entry) => entry.type === 'user_comment')).toEqual([]);
  await app.close();
});

it('refuses a plan rejection with feedback as outdated when the plan changed while it waited, and changes nothing', async () => {
  const id = world.createTask('t');
  const run = planReviewRun(id, 'plan A');
  const app = Fastify();
  await app.register(unitsRoutes, world.unitsRouteOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const rejecting = app.inject({ method: 'POST', url: '/api/units/10/approve-plan', payload: { taskId: id, approved: false, feedback: 'please redo this part' } });
  await waitForDegradedLogs(id, 1);
  world.taskRepo.updateRun(run, { planMarkdown: 'plan B' });
  release();
  await holding;
  const res = await rejecting;

  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ code: 'plan_outdated' });
  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('phase_review');
  expect(task.planMarkdown).toBe('plan B');
  expect(logsContaining(id, 'plan_changes_requested')).toBe(0);
  expect(world.logRepo.findByTask(id).filter((entry) => entry.type === 'user_comment')).toEqual([]);
  await app.close();
});

it('sends a waited-on answer to no run when a later run is waiting for input with the same questions', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const order: string[] = [];
  const transitioned = vi.fn();
  const started = vi.fn();
  const waiting = world.executeUseCase.followUp(10, id, 'old answer', answerOptions(run, 'old', order, transitioned, started))
    .then(() => 'resolved', (err: unknown) => err);
  await microtasks();
  const later = world.taskRepo.startRun(id, { unitId: 10, serverName: 'srv' });
  world.taskRepo.updateStatus(later, 'waiting_input');
  world.taskRepo.updateRun(later, { pendingQuestions: JSON.stringify([{ text: 'Which?', type: 'text' }]) });
  release();
  await holding;
  const outcome = await waiting;

  expect(outcome).toBeInstanceOf(OutdatedStartError);
  expect(transitioned).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
  expect(order).toEqual([]);
  expect(answersSubmitted(id)).toBe(0);
  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('waiting_input');
  expect(task.pendingQuestions).toBe(JSON.stringify([{ text: 'Which?', type: 'text' }]));
  expect(world.taskRepo.currentRun(id).runId).toBe(later.runId);
});

it('accepts only one of two plan approvals that waited together, with the real use case and thread gate', async () => {
  const id = world.createTask('t');
  planReviewRun(id, 'plan A');
  const app = Fastify();
  await app.register(unitsRoutes, world.unitsRouteOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const payload = { taskId: id, approved: true };
  const first = app.inject({ method: 'POST', url: '/api/units/10/approve-plan', payload });
  const second = app.inject({ method: 'POST', url: '/api/units/10/approve-plan', payload });
  await waitForDegradedLogs(id, 2);
  release();
  await holding;
  const responses = await Promise.all([first, second]);

  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  const rejected = responses.find((response) => response.statusCode === 409)!;
  expect(rejected.json()).toMatchObject({ code: 'plan_outdated' });
  expect(logsContaining(id, 'plan_approved')).toBe(1);
  await new Promise((resolve) => setImmediate(resolve));
  await app.close();
});

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
}

function spyFollowUp() {
  const options: Array<FollowUpOptions | undefined> = [];
  const afterTransition: Array<{ status: string; pendingQuestions: string | null; selfReviewCount: number }> = [];
  const pending: Promise<unknown>[] = [];
  const original = world.executeUseCase.followUp.bind(world.executeUseCase);
  vi.spyOn(world.executeUseCase, 'followUp').mockImplementation((unitId, taskId, comment, opts) => {
    let passedOpts = opts;
    if (opts?.transition) {
      const originalTransition = opts.transition;
      const wrappedTransition = (task: Parameters<NonNullable<FollowUpOptions['transition']>>[0], run: Parameters<NonNullable<FollowUpOptions['transition']>>[1]): void => {
        originalTransition(task, run);
        const current = world.taskRepo.findById(run.taskId)!;
        afterTransition.push({ status: current.status, pendingQuestions: current.pendingQuestions, selfReviewCount: current.selfReviewCount });
      };
      passedOpts = { ...opts, transition: wrappedTransition };
    }
    options.push(passedOpts);
    const result = original(unitId, taskId, comment, passedOpts);
    pending.push(result.catch(() => undefined));
    return result;
  });
  return {
    options,
    afterTransition,
    settle: async () => {
      await Promise.all(pending);
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

it('a plain comment approved while waiting for answers is an ordinary follow-up: it leaves the questions and their review count alone', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  world.taskRepo.updateRun(run, { selfReviewCount: 2 });
  world.taskRepo.update(id, { inputTrust: 'untrusted', source: 'github' });
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.register(unitsRoutes, world.unitsRouteOptions());
  await app.ready();
  const followUp = spyFollowUp();

  const first = await app.inject({
    method: 'POST', url: '/api/units/10/follow-up', payload: { taskId: id, comment: 'just a comment', phaseNames: [] },
  });
  expect(first.statusCode).toBe(409);
  expect(first.json()).toMatchObject({ error: 'execution_pending_approval' });
  const pending = world.taskRepo.findById(id)!;
  expect(pending.pendingOperation).toBe('follow_up');
  expect(pending.pendingOperationPriorStatus).toBe('waiting_input');
  expect(pending.pendingFollowUpPhases).toBe('[]');

  const approval = await app.inject({ method: 'GET', url: `/api/tasks/${id}/execution-approval` });
  const fingerprint = approval.json().fingerprint as string;
  const approved = await app.inject({ method: 'POST', url: `/api/tasks/${id}/approve-execution`, payload: { approved: true, fingerprint } });
  expect(approved.statusCode).toBe(200);
  await waitFor(() => followUp.options.length === 2);
  await followUp.settle();
  await waitFor(() => logsContaining(id, 'approved_operation_failed') >= 1);

  const passed = followUp.options.at(-1);
  expect(passed?.phaseNames).toEqual([]);
  expect(passed?.answersQuestion).toBeUndefined();
  expect(passed?.transition).toBeUndefined();
  const task = world.taskRepo.findById(id)!;
  expect(task.pendingQuestions).toBe(JSON.stringify([{ text: 'Which?', type: 'text' }]));
  expect(task.selfReviewCount).toBe(0);
  expect(answersSubmitted(id)).toBe(0);
  await app.close();
});

it('an answer approved while waiting for answers still clears the questions, as /answer does', async () => {
  const id = world.createTask('t');
  questionRun(id);
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const answering = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  await waitForDegradedLogs(id, 1);
  world.taskRepo.update(id, { inputTrust: 'untrusted', source: 'github' });
  release();
  await holding;
  const blocked = await answering;
  expect(blocked.statusCode).toBe(409);
  expect(blocked.json()).toMatchObject({ error: 'execution_pending_approval' });
  const pending = world.taskRepo.findById(id)!;
  expect(pending.pendingOperation).toBe('follow_up');
  expect(pending.pendingOperationPriorStatus).toBe('waiting_input');
  expect(pending.pendingFollowUpPhases).toBeNull();
  expect(pending.pendingQuestions).toBe(JSON.stringify([{ text: 'Which?', type: 'text' }]));

  const followUp = spyFollowUp();
  const approval = await app.inject({ method: 'GET', url: `/api/tasks/${id}/execution-approval` });
  const fingerprint = approval.json().fingerprint as string;
  const approved = await app.inject({ method: 'POST', url: `/api/tasks/${id}/approve-execution`, payload: { approved: true, fingerprint } });
  expect(approved.statusCode).toBe(200);
  await waitFor(() => answersSubmitted(id) === 1);

  const passed = followUp.options.at(-1);
  expect(passed?.answersQuestion).toBe(true);
  expect(typeof passed?.transition).toBe('function');
  await waitFor(() => followUp.afterTransition.length === 1);
  expect(followUp.afterTransition[0]).toMatchObject({ pendingQuestions: null });
  await followUp.settle();
  await app.close();
});

it('after an approved answer fails to create its window, the questions and answer text remain and the same answer can be sent again', async () => {
  const id = world.createTask('t');
  questionRun(id);
  const questions = JSON.stringify([{ text: 'Which?', type: 'text' }]);
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const answering = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  await waitForDegradedLogs(id, 1);
  world.taskRepo.update(id, { inputTrust: 'untrusted', source: 'github' });
  release();
  await holding;
  const blocked = await answering;
  expect(blocked.statusCode).toBe(409);
  expect(world.taskRepo.findById(id)).toMatchObject({ pendingOperation: 'follow_up', pendingFollowUpPhases: null });

  const followUp = spyFollowUp();
  world.listWorkspaces.mockImplementation(async () => [{ name: 'azito', kind: 'tmux', windows: [] }]);
  world.openWindow.mockRejectedValueOnce(new Error('window boom'));
  const approval = await app.inject({ method: 'GET', url: `/api/tasks/${id}/execution-approval` });
  const fingerprint = approval.json().fingerprint as string;
  const approved = await app.inject({ method: 'POST', url: `/api/tasks/${id}/approve-execution`, payload: { approved: true, fingerprint } });
  expect(approved.statusCode).toBe(200);
  await waitFor(() => logsContaining(id, 'approved_operation_failed') >= 1);

  expect(world.openWindow).toHaveBeenCalledTimes(1);
  let task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('waiting_input');
  expect(task.pendingQuestions).toBe(questions);
  expect(task.pendingOperation).toBeNull();
  expect(logsContaining(id, 'answer_not_sent')).toBeGreaterThanOrEqual(1);
  const comments = world.logRepo.findByTask(id).filter((entry) => entry.type === 'user_comment' && entry.content.includes('Option A'));
  expect(comments).toHaveLength(1);

  const again = await app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  expect(again.statusCode).toBe(200);
  task = world.taskRepo.findById(id)!;
  expect(task.pendingQuestions).toBeNull();
  await waitFor(() => followUp.afterTransition.length >= 1);
  expect(followUp.afterTransition.at(-1)).toMatchObject({ pendingQuestions: null });
  await followUp.settle();
  await app.close();
});

it('when the server disappears while plan approval waits, the request errors and the plan stays in phase_review', async () => {
  const id = world.createTask('t');
  planReviewRun(id, 'plan A');
  const app = Fastify();
  await app.register(unitsRoutes, world.unitsRouteOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const approving = app.inject({ method: 'POST', url: '/api/units/10/approve-plan', payload: { taskId: id, approved: true } });
  await waitForDegradedLogs(id, 1);
  world.setServerMissing('srv');
  release();
  await holding;
  const res = await approving;

  expect(res.statusCode).toBe(500);
  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('phase_review');
  expect(task.planMarkdown).toBe('plan A');
  expect(task.pendingOperation).toBeNull();
  expect(logsContaining(id, 'plan_approved')).toBe(0);
  await app.close();
});

it('a plan approval stopped by the gate is recorded as resume_await_plan_review, and after approval the same decision goes on as plan approval', async () => {
  const id = world.createTask('t');
  planReviewRun(id, 'plan A');
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.register(unitsRoutes, world.unitsRouteOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const approving = app.inject({ method: 'POST', url: '/api/units/10/approve-plan', payload: { taskId: id, approved: true } });
  await waitForDegradedLogs(id, 1);
  world.taskRepo.update(id, { inputTrust: 'untrusted', source: 'github' });
  release();
  await holding;
  const blocked = await approving;

  expect(blocked.statusCode).toBe(409);
  expect(blocked.json()).toMatchObject({ error: 'execution_pending_approval' });
  let task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('pending_approval');
  expect(task.pendingOperation).toBe('resume_await_plan_review');
  expect(task.pendingOperationPriorStatus).toBe('phase_review');
  expect(logsContaining(id, 'plan_approved')).toBe(0);

  const approval = await app.inject({ method: 'GET', url: `/api/tasks/${id}/execution-approval` });
  const fingerprint = approval.json().fingerprint as string;
  const approved = await app.inject({ method: 'POST', url: `/api/tasks/${id}/approve-execution`, payload: { approved: true, fingerprint } });
  expect(approved.statusCode).toBe(200);
  await new Promise((resolve) => setImmediate(resolve));
  task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('phase_review');
  expect(task.pendingOperation).toBeNull();
  expect(logsContaining(id, 'plan_approved')).toBe(0);

  const resubmitted = await app.inject({ method: 'POST', url: '/api/units/10/approve-plan', payload: { taskId: id, approved: true } });
  expect(resubmitted.statusCode).toBe(200);
  expect(logsContaining(id, 'plan_approved')).toBe(1);
  await new Promise((resolve) => setImmediate(resolve));
  task = world.taskRepo.findById(id)!;
  expect(task.pendingOperation).toBeNull();
  expect(task.status).not.toBe('pending_approval');
  await app.close();
});

it('when the Unit assignment disappears while an answer waits, the task stays waiting_input and the same answer works once it is restored', async () => {
  const id = world.createTask('t');
  questionRun(id);
  const questions = JSON.stringify([{ text: 'Which?', type: 'text' }]);
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  const followUp = spyFollowUp();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();

  const answering = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  await waitForDegradedLogs(id, 1);
  world.setDefaultUnitId(null);
  release();
  await holding;
  const failed = await answering;

  expect(failed.statusCode).toBe(500);
  let task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('waiting_input');
  expect(task.pendingQuestions).toBe(questions);
  expect(task.pendingOperation).toBeNull();
  expect(logsContaining(id, 'env_resolution_failed')).toBeGreaterThanOrEqual(1);
  expect(answersSubmitted(id)).toBe(0);
  expect(logsContaining(id, 'answer_not_sent')).toBeGreaterThanOrEqual(1);
  expect(world.logRepo.findByTask(id).filter((entry) => entry.type === 'user_comment')).toHaveLength(1);

  world.setDefaultUnitId(10);
  const sent: string[] = [];
  stubFollowUpRuntime(async (_ctx, prompt) => { sent.push(prompt); });
  const retried = await app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  expect(retried.statusCode).toBe(200);
  task = world.taskRepo.findById(id)!;
  expect(task.pendingQuestions).toBeNull();
  expect(answersSubmitted(id)).toBe(1);
  await waitFor(() => followUp.afterTransition.length >= 1);
  expect(followUp.afterTransition.at(-1)).toMatchObject({ pendingQuestions: null });
  await followUp.settle();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('Option A');
  await app.close();
});

type Any = any;
function uc(): Any { return world.executeUseCase as Any; }
function answerComments(id: number) {
  return world.logRepo.findByTask(id).filter((entry) => entry.type === 'user_comment');
}
async function appWithRoutes(): Promise<Any> {
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.register(unitsRoutes, world.unitsRouteOptions());
  await app.ready();
  return app;
}
async function heldPendingAnswer(app: Any, id: number): Promise<void> {
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();
  const answering = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  await waitForDegradedLogs(id, 1);
  world.taskRepo.update(id, { inputTrust: 'untrusted', source: 'github' });
  release();
  await holding;
  const res = await answering;
  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ error: 'execution_pending_approval' });
  expect(world.taskRepo.findById(id)).toMatchObject({
    status: 'pending_approval', pendingOperation: 'follow_up', pendingOperationPriorStatus: 'waiting_input', pendingFollowUpPhases: null,
  });
}
async function approveExecution(app: Any, id: number): Promise<void> {
  const approval = await app.inject({ method: 'GET', url: `/api/tasks/${id}/execution-approval` });
  expect(approval.statusCode).toBe(200);
  const approved = await app.inject({
    method: 'POST', url: `/api/tasks/${id}/approve-execution`, payload: { approved: true, fingerprint: approval.json().fingerprint },
  });
  expect(approved.statusCode).toBe(200);
}
function stubFollowUpRuntime(
  sendPrompt: (ctx: Any, prompt: string) => Promise<void>,
  windows: string[] = [],
): { sendPrompt: ReturnType<typeof vi.fn> } {
  const stream = { stop: vi.fn(), getFilePath: () => '/tmp/azito-follow-up-signal' };
  world.listWorkspaces.mockImplementation(async () => [{ name: 'azito', kind: 'tmux', windows: windows.map((name) => ({ name })) }]);
  uc().workerWaiter = {
    startPaneStream: () => stream,
    streamFailure: () => null,
    waitForWorker: () => new Promise(() => {}),
  };
  uc().resolveFollowUpDirectory = async () => null;
  const runtime = {
    resume: async () => 'claude --resume x',
    buildFollowUpEnvelope: (c: Any) => ({ signalStream: stream, markerizedPrompt: c.prompt, httpSignalTurn: null }),
    sendPrompt: vi.fn(sendPrompt),
  };
  uc().runtimeRegistry = { get: () => runtime };
  return { sendPrompt: runtime.sendPrompt };
}

it('answers a legacy question without a type through the HTTP route and delivers the answer', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  world.taskRepo.updateRun(run, { pendingQuestions: JSON.stringify([{ text: 'Color?', options: ['blue'] }]) });
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  const sent: string[] = [];
  stubFollowUpRuntime(async (_ctx, prompt) => { sent.push(prompt); });

  const res = await app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'blue' }] } });

  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ ok: true });
  await waitFor(() => sent.length === 1);
  expect(sent[0]).toContain('Q: Color?\nA: blue');
  expect(world.taskRepo.findById(id)).toMatchObject({ status: 'in_progress', pendingQuestions: null });
  expect(answersSubmitted(id)).toBe(1);
  await app.close();
});

it.each([
  ['question instead of text', JSON.stringify([{ question: 'Color?', type: 'text' }])],
  ['a string question element', JSON.stringify(['Color?'])],
])('preserves the legacy answer prompt for %s', async (_name, questions) => {
  const id = world.createTask('t');
  const run = questionRun(id);
  world.taskRepo.updateRun(run, { pendingQuestions: questions });
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  const sent: string[] = [];
  stubFollowUpRuntime(async (_ctx, prompt) => { sent.push(prompt); });

  const res = await app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'blue' }] } });

  expect(res.statusCode).toBe(200);
  await waitFor(() => sent.length === 1);
  expect(sent[0]).toContain('Q: undefined\nA: blue');
  expect(world.taskRepo.findById(id)).toMatchObject({ status: 'in_progress', pendingQuestions: null });
  expect(answersSubmitted(id)).toBe(1);
  await app.close();
});

it('checks for the task before rejecting a missing answer array', async () => {
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();

  const res = await app.inject({ method: 'POST', url: '/api/tasks/999/answer', payload: {} });

  expect(res.statusCode).toBe(404);
  expect(res.json()).toEqual({ error: 'Task not found' });
  await app.close();
});

it('approved answer refused by the input policy: the question and waiting_input stay, the answer is recorded once and nothing is sent', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  const questions = world.taskRepo.findById(id)!.pendingQuestions;
  const app = await appWithRoutes();
  await heldPendingAnswer(app, id);
  uc().projectServerRepo.find(1, 'srv').inputPolicy = 'deny';
  await approveExecution(app, id);
  await waitFor(() => logsContaining(id, 'approved_operation_failed') >= 1);

  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('waiting_input');
  expect(task.pendingQuestions).toBe(questions);
  expect(task.pendingOperation).toBeNull();
  expect(world.taskRepo.currentRun(id).runId).toBe(run.runId);
  expect(answerComments(id)).toHaveLength(1);
  expect(logsContaining(id, 'answer_not_sent')).toBeGreaterThanOrEqual(1);
  expect(answersSubmitted(id)).toBe(0);
  expect(world.openWindow).not.toHaveBeenCalled();
  expect(world.muxDriver.captureScreen).not.toHaveBeenCalled();
  await app.close();
});

it('an answer blocked again inside the lock goes back to pending_approval with waiting_input prior status and no phase list', async () => {
  const id = world.createTask('t');
  questionRun(id);
  const questions = world.taskRepo.findById(id)!.pendingQuestions;
  const app = await appWithRoutes();
  await heldPendingAnswer(app, id);

  const sent: string[] = [];
  const runtime = stubFollowUpRuntime(async (_ctx, prompt) => { sent.push(prompt); });
  let edited = false;
  world.listWorkspaces.mockImplementation(async () => {
    if (!edited) {
      edited = true;
      world.taskRepo.update(id, { description: 'changed while the approved answer had the lock' });
    }
    return [{ name: 'azito', kind: 'tmux', windows: [] }];
  });
  await approveExecution(app, id);
  await waitFor(() => logsContaining(id, 'execution_gate_blocked') >= 1);

  let task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('pending_approval');
  expect(task.pendingOperation).toBe('follow_up');
  expect(task.pendingOperationPriorStatus).toBe('waiting_input');
  expect(task.pendingFollowUpPhases).toBeNull();
  expect(task.pendingQuestions).toBe(questions);
  expect(answerComments(id)).toHaveLength(1);
  expect(runtime.sendPrompt).not.toHaveBeenCalled();
  expect(sent).toEqual([]);

  // The next approval still counts as an answer and sends it once, without writing the answer text a second time.
  world.listWorkspaces.mockImplementation(async () => [{ name: 'azito', kind: 'tmux', windows: [] }]);
  await approveExecution(app, id);
  await waitFor(() => sent.length === 1);
  task = world.taskRepo.findById(id)!;
  expect(task.pendingQuestions).toBeNull();
  expect(sent[0]).toContain('Option A');
  expect(answerComments(id)).toHaveLength(1);
  expect(runtime.sendPrompt).toHaveBeenCalledTimes(1);
  await app.close();
});

it('an approved answer that fails to create its window: the question and waiting_input return, the answer is recorded once and no prompt is sent', async () => {
  const id = world.createTask('t');
  questionRun(id);
  const questions = world.taskRepo.findById(id)!.pendingQuestions;
  const app = await appWithRoutes();
  await heldPendingAnswer(app, id);

  const runtime = stubFollowUpRuntime(async () => {});
  world.openWindow.mockRejectedValueOnce(new Error('window boom'));
  await approveExecution(app, id);
  await waitFor(() => logsContaining(id, 'approved_operation_failed') >= 1);

  expect(world.openWindow).toHaveBeenCalledTimes(1);
  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('waiting_input');
  expect(task.pendingQuestions).toBe(questions);
  expect(task.pendingOperation).toBeNull();
  expect(answerComments(id)).toHaveLength(1);
  expect(logsContaining(id, 'answer_not_sent')).toBeGreaterThanOrEqual(1);
  expect(runtime.sendPrompt).not.toHaveBeenCalled();
  await app.close();
});

it('an approved answer stopped by sendPrompt before Enter goes back to waiting_input and is not sent twice', async () => {
  const id = world.createTask('t');
  questionRun(id);
  const questions = world.taskRepo.findById(id)!.pendingQuestions;
  const app = await appWithRoutes();
  await heldPendingAnswer(app, id);

  const sent: string[] = [];
  const runtime = stubFollowUpRuntime(async (_ctx, prompt) => {
    sent.push(prompt);
    throw markWorkerPromptSubmission(new Error('input is not ready'), 'no');
  });
  await approveExecution(app, id);
  await waitFor(() => logsContaining(id, 'answer_not_sent') >= 1);

  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('waiting_input');
  expect(task.pendingQuestions).toBe(questions);
  expect(task.pendingOperation).toBeNull();
  expect(answerComments(id)).toHaveLength(1);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('Option A');
  expect(runtime.sendPrompt).toHaveBeenCalledTimes(1);
  await app.close();
});

async function runWithFakeTimers<T>(work: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const settled = work().then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
    await vi.advanceTimersByTimeAsync(120_000);
    const outcome = await settled;
    if (outcome.ok) return outcome.value;
    throw outcome.error;
  } finally {
    vi.useRealTimers();
  }
}

function realTuiFollowUpRuntime(mode: 'capture_fails_after_enter' | 'input_unreadable_after_enter') {
  const pane = createFakeWorkerPane({});
  const typedInstruction = 'AZITO prompt file. Read the file named at the end of this line and carry out every instruction in it exactly: /tmp/azito-prompt-1-ab.md';
  const stream = { stop: vi.fn(), getFilePath: () => '/tmp/azito-follow-up-signal' };
  const state = { submitted: false, captureFailed: false };
  world.muxDriver.paneCommandByHandle.mockImplementation(async () => 'fakeagent');
  world.muxDriver.captureScreen.mockImplementation(async () => {
    if (mode === 'capture_fails_after_enter' && state.submitted && !state.captureFailed) {
      state.captureFailed = true;
      throw new Error('capture-pane failed');
    }
    const stdout = mode === 'input_unreadable_after_enter' && state.submitted
      ? 'Do you want to proceed? 1. Yes 2. No'
      : pane.screen();
    return { stdout, stderr: '', code: 0 };
  });
  const workerInput = {
    sendPrompt: vi.fn(async () => {}),
    typePrompt: vi.fn(async (_server: unknown, _handle: unknown, text: string) => { pane.sendKeys([text]); }),
    submitPrompt: vi.fn(async () => { state.submitted = true; pane.sendKeys(['Enter']); }),
    clearInputLine: vi.fn(async () => { pane.clear(); }),
  };
  const promptFiles = { stage: vi.fn(async () => typedInstruction) };
  const runtime = new TuiWorkerRuntime(workerInput as never, {} as never, {} as never, {} as never, '', promptFiles as never);
  vi.spyOn(runtime, 'buildFollowUpEnvelope').mockReturnValue({
    signalStream: stream as never, markerizedPrompt: 'the prompt', httpSignalTurn: null,
  });
  const originalSendPrompt = runtime.sendPrompt.bind(runtime);
  let calledResolve!: () => void;
  let finishedResolve!: () => void;
  const called = new Promise<void>((r) => { calledResolve = r; });
  const finished = new Promise<void>((r) => { finishedResolve = r; });
  vi.spyOn(runtime, 'sendPrompt').mockImplementation(async (ctx, prompt) => {
    calledResolve();
    try {
      return await runWithFakeTimers(() => originalSendPrompt(ctx, prompt));
    } finally {
      finishedResolve();
    }
  });
  uc().workerWaiter = {
    startPaneStream: () => stream,
    streamFailure: () => null,
    waitForWorker: () => new Promise(() => {}),
  };
  uc().runtimeRegistry = { get: () => runtime };
  return { runtime, called, finished, workerInput, promptFiles, pane, typedInstruction };
}

it('an answer whose Enter was sent and then failed to read the screen is not restored, is recorded once and reaches the worker once', async () => {
  const id = world.createTask('t');
  questionRun(id);
  addPrimaryWindowForFollowUp(id);
  (uc().unitRepo.findById(10) as Any).workerType = 'claude';
  const app = await appWithRoutes();
  await heldPendingAnswer(app, id);

  const h = realTuiFollowUpRuntime('capture_fails_after_enter');
  await approveExecution(app, id);
  await h.called;
  await h.finished;
  await waitFor(() => logsContaining(id, 'send_error') >= 1);

  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('failed');
  expect(task.pendingQuestions).toBeNull();
  expect(answerComments(id)).toHaveLength(1);
  expect(h.runtime.sendPrompt).toHaveBeenCalledTimes(1);
  expect(h.workerInput.typePrompt).toHaveBeenCalledTimes(1);
  expect(h.workerInput.submitPrompt).toHaveBeenCalledTimes(1);
  expect(h.promptFiles.stage).toHaveBeenCalledTimes(1);
  expect(h.pane.submitted).toEqual([h.typedInstruction]);
  expect(logsContaining(id, 'answer_not_sent')).toBe(0);
  await app.close();
});

it('an answer whose input cannot be read after Enter is not restored, is recorded once and reaches the worker once', async () => {
  const id = world.createTask('t');
  questionRun(id);
  addPrimaryWindowForFollowUp(id);
  (uc().unitRepo.findById(10) as Any).workerType = 'claude';
  const app = await appWithRoutes();
  await heldPendingAnswer(app, id);

  const h = realTuiFollowUpRuntime('input_unreadable_after_enter');
  await approveExecution(app, id);
  await h.called;
  await h.finished;
  await waitFor(() => logsContaining(id, 'worker_not_ready') >= 1);

  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('failed');
  expect(task.pendingQuestions).toBeNull();
  expect(answerComments(id)).toHaveLength(1);
  expect(h.runtime.sendPrompt).toHaveBeenCalledTimes(1);
  expect(h.workerInput.typePrompt).toHaveBeenCalledTimes(1);
  expect(h.workerInput.submitPrompt).toHaveBeenCalledTimes(1);
  expect(h.promptFiles.stage).toHaveBeenCalledTimes(1);
  expect(h.pane.submitted).toEqual([h.typedInstruction]);
  expect(logsContaining(id, 'answer_not_sent')).toBe(0);
  await app.close();
});

it('an answer that fails on a review task with no waiting question goes back to review', async () => {
  const id = world.createTask('t');
  const run = world.seedActive(id, `w${id}`);
  world.taskRepo.updateStatus(run, 'review');
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  let release!: () => void;
  const holding = world.gate.withActive(id, () => new Promise<void>((r) => { release = r; }));
  await microtasks();
  const answering = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  await waitForDegradedLogs(id, 1);
  world.setDefaultUnitId(null);
  release();
  await holding;
  const failed = await answering;

  expect(failed.statusCode).toBe(500);
  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('review');
  expect(task.pendingQuestions).toBeNull();
  expect(answerComments(id)).toHaveLength(1);
  expect(logsContaining(id, 'answer_not_sent')).toBeGreaterThanOrEqual(1);
  expect(answersSubmitted(id)).toBe(0);
  await app.close();
});

async function archiveWhileSending(marked: Error): Promise<{ id: number }> {
  const id = world.createTask('t');
  questionRun(id);
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  let rejectPrompt!: (err: unknown) => void;
  const runtime = stubFollowUpRuntime(async () => {
    await new Promise<void>((_, reject) => { rejectPrompt = reject; });
  });
  const res = await app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  expect(res.statusCode).toBe(200);
  await waitFor(() => runtime.sendPrompt.mock.calls.length === 1);
  await world.archiveService.archive(id, OPERATOR_PRINCIPAL, { endConversations: false });
  expect(world.taskArchivedAt(id)).not.toBeNull();
  rejectPrompt(marked);
  await app.close();
  return { id };
}

it('archiving while a prompt is being sent does not restore the question when the prompt certainly was not submitted', async () => {
  const { id } = await archiveWhileSending(markWorkerPromptSubmission(new Error('input is not ready'), 'no'));
  await waitFor(() => logsContaining(id, 'answer_not_sent') >= 1);

  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('archived');
  expect(world.taskArchivedAt(id)).not.toBeNull();
  expect(task.pendingQuestions).toBeNull();
  expect(answerComments(id)).toHaveLength(1);
  expect(logsContaining(id, 'send_error')).toBe(0);
});

it('archiving while a prompt is being sent does not overwrite the archived status with failed', async () => {
  const { id } = await archiveWhileSending(new Error('send-keys failed after Enter'));
  await waitFor(() => logsContaining(id, 'send_error') >= 1);

  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('archived');
  expect(world.taskArchivedAt(id)).not.toBeNull();
  expect(answerComments(id)).toHaveLength(1);
  expect(logsContaining(id, 'answer_not_sent')).toBe(0);
});

it.each([
  ['a refusal inside it wrote failed first', 'failed' as const, true, 'waiting_input'],
  ['it had gone on to a next phase', 'running' as const, false, 'failed'],
])('an answer that fails after %s ends as it should', async (_name, written, unsent, expected) => {
  const id = world.createTask('t');
  const run = questionRun(id);
  stubFollowUpRuntime(async () => {
    world.taskRepo.updateStatus(run, written);
    const err = new Error('stopped');
    throw unsent ? markWorkerPromptSubmission(err, 'no') : err;
  });
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  const res = await app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  expect(res.statusCode).toBe(200);
  await waitFor(() => world.taskRepo.findById(id)!.status === expected);
  expect(world.taskRepo.findById(id)!.pendingQuestions !== null).toBe(unsent);
  await app.close();
});

it('an answer refused after its base branch was detected does not start or overwrite the changed task', async () => {
  const id = world.createTask('t');
  const run = questionRun(id);
  world.taskRepo.update(id, { baseBranch: null });
  let enteredRun!: () => void;
  const runEntered = new Promise<void>((r) => { enteredRun = r; });
  let releaseRun!: () => void;
  const runReleased = new Promise<void>((r) => { releaseRun = r; });
  world.transport.run.mockImplementation(async () => {
    enteredRun();
    await runReleased;
    return { stdout: '', stderr: '', code: 0 };
  });
  const app = Fastify();
  await app.register(tasksRoutes, world.routeOptions());
  await app.ready();
  const answering = app.inject({ method: 'POST', url: `/api/tasks/${id}/answer`, payload: { answers: [{ index: 0, value: 'Option A' }] } });
  await runEntered;
  const changed = JSON.stringify([{ text: 'Changed?', type: 'text' }]);
  world.taskRepo.updateRun(run, { pendingQuestions: changed });
  releaseRun();
  const res = await answering;

  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ code: 'answer_outdated' });
  const task = world.taskRepo.findById(id)!;
  expect(task.status).toBe('waiting_input');
  expect(task.pendingQuestions).toBe(changed);
  expect(answersSubmitted(id)).toBe(0);
  expect(answerComments(id)).toHaveLength(1);
  await app.close();
});

function addPrimaryWindowForFollowUp(id: number): void {
  const windowName = `w${id}`;
  world.addPrimaryWindow(id, windowName);
  world.listWorkspaces.mockImplementation(async () => [{
    name: 'azito', kind: 'tmux', windows: [{ name: windowName }],
  }]);
}

/** A wait of a start, held until the test lets it go. */
function held<T>(value: () => T): { entered: Promise<void>; release: () => void; wait: () => Promise<T> } {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  return { entered, release, wait: async () => { enter(); await released; return value(); } };
}

describe('a start that is stopped before its worker is at work', () => {
  const stops: Array<[string, (id: number) => Promise<unknown>]> = [
    ['the task is deleted', async (id) => {
      const app = Fastify();
      await app.register(tasksRoutes, {
        ...world.routeOptions(), executeTaskUseCase: world.executeUseCase,
        deleteThread: async (_id, _running, _principal, work) => { await work(); return null; },
        threadConversations: { adoptLoose: () => 0 } as never,
      });
      const res = await app.inject({ method: 'DELETE', url: `/api/tasks/${id}` });
      expect(res.body).toBe('{"ok":true}');
      expect(res.statusCode).toBe(200);
      await app.close();
    }],
    ['the Unit is stopped', async (id) => { expect(world.executeUseCase.stop(10, id)).toBe(true); }],
    ['its project is being deleted', async (id) => { expect(world.executeUseCase.stopByTaskId(id)).toBe(true); }],
  ];

  const waits = {
    'the window is being made': () => {
      const hold = held(() => ({ ref: { kind: 'tmux' as const, workspace: 'azito', window: 'w-srv' }, result: { stdout: '', stderr: '', code: 0 }, windowName: 'w-srv' }));
      world.openWindow.mockImplementation(hold.wait);
      return hold;
    },
    'the worktree is being made': () => {
      const hold = held(() => ({ path: '/repo/.worktrees/g2-1', branch: 'task/g2-1-slug' }));
      world.worktrees.create.mockImplementation(hold.wait);
      return hold;
    },
    'the worker is coming up': () => {
      world.setWorkerType('claude');
      const hold = held(() => 'claude');
      vi.spyOn(TuiWorkerRuntime.prototype, 'launch').mockImplementation(hold.wait);
      return hold;
    },
  };

  describe.each(Object.entries(waits))('while %s', (wait, holdAt) => {
    it.each(stops)('takes back the window and the worktree when %s', async (_name, stop) => {
      const id = world.createTask('t');
      world.transport.run.mockImplementation(async () => ({ stdout: '', stderr: '', exitCode: 0, code: 0 }));
      world.taskRepo.update(id, { baseBranch: 'main' });
      // The window's ref is made from the kind of the driver.
      Object.assign(world.muxDriver, { kind: 'tmux' });
      const hold = holdAt();
      const starting = world.executeUseCase.execute(10, id).then(() => null, (err: unknown) => err);
      await Promise.race([hold.entered, starting.then((err) => { throw new Error(`the start ended before the wait: ${String(err)}`); })]);

      const stopping = stop(id);
      // The request is taken in before the wait ends; a deletion then waits for the start.
      await new Promise((resolve) => setTimeout(resolve, 100));
      hold.release();
      await stopping;
      expect(await starting).toMatchObject({ name: 'StartStoppedError' });

      expect(world.closeCalls.length).toBeGreaterThan(0);
      expect(world.executeUseCase.getRunning()).toEqual({});
      expect(world.windowRepo.findByTask(id)).toEqual([]);
      if (wait !== 'the window is being made') expect(world.worktrees.removeIfClean).toHaveBeenCalledWith('/repo', expect.stringContaining('.worktrees'), false);
    });
  });
});

describe('a stopped start whose window does not close', () => {
  /** The task deletion as the route does it, over the real execution. */
  async function deletion(id: number) {
    const app = Fastify();
    await app.register(tasksRoutes, {
      ...world.routeOptions(), executeTaskUseCase: world.executeUseCase,
      deleteThread: async (_id, _running, _principal, work) => { await work(); return null; },
      threadConversations: { adoptLoose: () => 0 } as never,
    });
    return { send: () => app.inject({ method: 'DELETE', url: `/api/tasks/${id}` }), close: () => app.close() };
  }

  it('keeps the worktree and the task, and says so to what deletes it, until the window is gone', async () => {
    const id = world.createTask('t');
    world.transport.run.mockImplementation(async () => ({ stdout: '', stderr: '', exitCode: 0, code: 0 }));
    world.taskRepo.update(id, { baseBranch: 'main' });
    let windowThere = true;
    Object.assign(world.muxDriver, {
      kind: 'tmux',
      closeWindow: vi.fn(async () => ({ stdout: '', stderr: 'the daemon refused', code: 1 })),
      windowExists: vi.fn(async () => windowThere),
    });
    const hold = held(() => ({ path: `/repo/.worktrees/g2-${id}`, branch: `task/g2-${id}-slug` }));
    world.worktrees.create.mockImplementation(hold.wait);
    const starting = world.executeUseCase.execute(10, id).then(() => null, (err: unknown) => err);
    await hold.entered;
    const request = await deletion(id);

    const answering = request.send();
    await new Promise((resolve) => setTimeout(resolve, 100));
    hold.release();
    const refused = await answering;
    expect(await starting).toMatchObject({ name: 'StartStoppedError' });

    expect([refused.statusCode, refused.json().code]).toEqual([409, 'start_not_stopped']);
    expect(world.worktrees.removeIfClean).not.toHaveBeenCalled();
    expect(world.taskRepo.findById(id)).not.toBeNull();
    expect(world.windowRepo.findByTask(id)).toHaveLength(1);
    await expect(world.executeUseCase.stopSettled(id)).resolves.toMatchObject({ threadId: id });
    // A later start that goes no further than a refusal has not taken the window over.
    vi.spyOn(world.taskRepo, 'findById').mockReturnValueOnce(null);
    await expect(world.executeUseCase.execute(10, id)).rejects.toThrow();
    await expect(world.executeUseCase.stopSettled(id)).resolves.toMatchObject({ threadId: id });
    windowThere = false;
    await expect(world.executeUseCase.stopSettled(id)).resolves.toBeNull();
    await request.close();
  });
});
