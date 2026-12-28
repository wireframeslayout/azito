import { EventEmitter } from 'events';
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
import { SqliteTaskTokenRepository } from '../tokens/SqliteTaskTokenRepository';
import { TaskCleanupService, type TaskCleanupDeps } from '../TaskCleanupService';
import { TaskThreadRunCloser } from '../TaskThreadRunCloser';
import { TaskRestoreService, type TaskRestoreDeps } from '../TaskRestoreService';
import type { RunRef } from '../../runs/Run';
import type { IExecutionLogRepository } from '../ExecutionLog';
import { ExecuteTaskUseCase } from './ExecuteTaskUseCase';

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
  transport: {
    run: ReturnType<typeof vi.fn>;
    entered: Promise<void>;
    release: () => void;
    released: () => boolean;
  };
  closeCalls: Array<{ released: boolean }>;
  stopByTaskId: ReturnType<typeof vi.fn>;
  server: Record<string, unknown>;
  setClosePause: (pause: ClosePause) => void;
  createTask: (title: string, parentId?: number | null) => number;
  seedActive: (id: number, tmuxWindow: string, agentSessionId?: string) => RunRef;
  addPrimaryWindow: (taskId: number, tmuxWindow: string) => number;
  taskArchivedAt: (id: number) => string | null;
}

let db: SqliteDatabase;
let world: World;

function buildWorld(): World {
  const taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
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
  const logRepo = { append: vi.fn(() => true), findByTask: () => [], findByRun: () => [], findByUnit: () => [] };
  const auditLog = { record: vi.fn() };
  const events = new EventEmitter();

  const server = {
    name: 'srv', type: 'local' as const, host: '', agentPort: null, agentToken: null, agentVersion: null,
    sshHost: null, hostProfile: null, sshHostFingerprint: null, defaultMux: 'tmux' as const, muxRuntime: 'system' as const,
    isolationIntent: false, isolationVerifiedAt: null, isolationReport: null, isolationCleanupReport: null, createdAt: '',
  };
  const projectServer = {
    projectId: 1, serverName: 'srv', workingDirectory: '/repo', branch: null, tmuxSession: 'azito',
    inputPolicy: 'allow' as const, distributeCode: false, distributionRepositoryId: null,
  };
  const project = {
    id: 1, name: 'P', slug: 'p', description: null, repositoryUrl: null, defaultBranch: null,
    sidekickPrompt: null, icon: null, color: null, defaultUnitId: 10, servers: [], repositories: [], windows: [],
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
    find: vi.fn(() => projectServer),
    findByProject: vi.fn(() => [projectServer]),
    findByServer: vi.fn(() => []),
  };
  const muxDriverRegistry = {
    resolve: vi.fn(() => ({ closeWindow, closePane: vi.fn(), listPanesByRef: vi.fn(async () => []) })),
    supportedKinds: vi.fn(() => ['tmux']),
  };
  const serverRepo = {
    findByName: vi.fn(() => server),
    findAll: vi.fn(() => [server]),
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
    taskTempFiles,
  };
  const cleanup = new TaskCleanupService(cleanupDeps);
  const closer = new TaskThreadRunCloser({
    taskRepo,
    taskCleanupService: cleanup,
    executeTaskUseCase: { stopByTaskId, events } as unknown as ExecuteTaskUseCase,
    windowRepo,
    projectRepo: projectRepo as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]['projectRepo'],
    logRepo: logRepo as unknown as IExecutionLogRepository,
    auditLog: auditLog as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]['auditLog'],
    log: { warn: noop },
  });
  const archiveService = new ThreadArchiveService(threadRepo, closer, gate);

  const executeUseCase = new ExecuteTaskUseCase(
    taskRepo,
    unitRepo as never,
    serverRepo as never,
    projectRepo as never,
    projectServerRepo as never,
    sidekickLoader as never,
    logRepo as never,
    { create: vi.fn(() => ({ remove: removeWorktree })) } as never,
    { findPullRequestByBranch: vi.fn(async () => null) } as never,
    transportFactory as never,
    {} as never,
    { generateSlug: vi.fn(async () => 'slug') } as never,
    {} as never,
    windowRepo,
    sessionStrategyFactory as never,
    { sync: vi.fn(async () => {}) } as never,
    {} as never,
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
  );

  const restoreService = new TaskRestoreService({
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
    gate,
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
    transport, closeCalls, stopByTaskId, server, setClosePause: (pause) => { closePause = pause; },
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
      const archiving = world.archiveService.archive(root, OPERATOR_PRINCIPAL);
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

      const archiving = world.archiveService.archive(root, OPERATOR_PRINCIPAL);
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
  const id = world.createTask('t', null);
  const run = world.seedActive(id);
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
