import { ISOLATION_MASKED_ENV } from '../../shared/auth/isolationMaskedEnv';
import type { HeldConversation } from '../agents/ConversationGate';
import type { ProgramLaunch } from '../agents/WorkerLaunch';
import { RunReplacedError } from '../../shared/runReplaced';
import { isPrimaryTaskWindow, savedPaneOrdinal, type IWindowRepository, type PaneLayout, type Window } from './Window';
import { taskResourceName } from '../../shared/resourceNames';
import { workerStartsAsProgram } from '../../shared/os/hostFeature';
import { HostProfileError } from '../../shared/os/hostProfile';
import { programFor } from '../agents/workerProgram';
import type { PaneProgram } from '../tmux/IMuxClient';
import { changeDirectoryLine, resolveShellDirectory } from '../../shared/os/changeDirectoryLine';
import { DuplicateAgentSessionError } from './DuplicateAgentSessionError';
import type { RespawnConversation, RespawnLaunchTarget } from '../agents/SessionStrategy';
import type { ConversationProbe } from './ConversationProbe';
import type { ServerConfig } from '../servers/Server';
import type { IMuxClient } from '../tmux/IMuxClient';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { muxRefFromTmuxTarget, type MuxDriverKind, type MuxRef, type PaneHandle } from '@azito/shared';
import type { ISessionStrategyFactory } from '../agents/SessionStrategy';
import type { ITaskRepository, Task } from '../tasks/Task';
import type { RunRef } from '../runs/Run';
import { assertLegacyContinuation, assertNotOwnedByBatch } from '../runs/runEngine';
import type { ExecResult } from '../servers/transport/ServerTransport';
import type { IUnitRepository } from '../units/Unit';
import type { IProjectRepository } from '../projects/Project';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import { resolveEffectiveInputPolicy } from '../projects/ProjectServer';
import type { IServerRepository } from '../servers/Server';
import type { SqliteProjectSecretRepository } from '../projects/SqliteProjectSecretRepository';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { argsContainSessionId } from '../transcripts/agentProcessDetection';
import type { ProcessEntry } from '../../shared/os/processList';
import type { IExecutionLogRepository } from '../tasks/ExecutionLog';
import { assertDirectoryContained } from '../git/PathContainment';
import { shellDialectFor, type ShellDialect } from '../../shared/os/shellDialect';
import { renderLaunchLine, type WorkerLaunch } from '../agents/WorkerLaunch';
import { buildClaudeAttachLaunch, buildClaudeLaunch } from '../agents/claude/launchCommand';
import type { SupervisorRegistry } from '../supervisors/SupervisorRegistry';
import { shouldSupervise, wrapWithSupervisor } from '../supervisors/SupervisorLaunch';
import type { SessionCaptureService } from './SessionCaptureService';
import { checkExecutionGate, ExecutionGateDeniedError, ExecutionGatePendingApprovalError, reverifyExecutionGateInLock } from '../tasks/execution/ExecutionGate';
import { resolveExecutionManifest, hashExecutionManifest, type RespawnManifestInput } from '../tasks/execution/ExecutionManifest';
import { appendLogAndEmit } from '../tasks/execution/AppendLog';
import { prepareClaudeLaunch } from '../agents/claude/prepareClaudeLaunch';
import { DaemonSessionChecker, type DaemonSessionVerdict } from '../agents/claude/DaemonSessionChecker';
import { verifyLaunchedWorker, type VerifyLaunchedResult } from './VerifyLaunchedWorker';
import { shouldBlockMcp } from '../agents/shouldBlockMcp';
import type { TaskPaneEnvironmentService } from '../tasks/execution/TaskPaneEnvironmentService';
import { resolveMuxWorkspace, resolveBaseBranch, resolveAndDetectBaseBranch } from '../tasks/execution/TaskExecutionEnv';
import {
  confirmOldWindowGone,
  createPlainWindowInLock,
  createRotatedWindow,
  createRotatedWindowInLock,
  createSecondaryWindowInLock,
  rollbackWindowReference,
  runExclusiveForTask,
  withServerLock,
  type ServerIsolationLock,
} from '../tasks/execution/WindowRotation';
import type { KeyedMutex } from '../../shared/keyedMutex';
import type { ThreadGate } from '../threads/ThreadGate';
import type { FolderGuard } from '../tasks/FolderGuard';
import { resolveKillOutcome } from '../tmux/killOutcome';
import { labelRegisteredWindow } from '../tmux/labelRegisteredWindow';
import { muxWindowTarget } from '../tmux/muxWindowTarget';
import { windowDisplayName, windowKindOf, windowRefOf } from '../tmux/windowIdentity';
import type { UnitTypeLoader } from '../sidekicks/UnitTypeLoader';
import type { SidekickPackageLoader } from '../sidekicks/SidekickPackageLoader';
import type { EventEmitter } from 'events';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Builds the `RespawnManifestInput` (ExecutionManifest.ts) for `win` — the
 * subset of a Window row's fields that decide what a respawn actually
 * launches. Exported (not a private method) because it must be computed
 * TWICE from the exact same Window row for the fingerprint to line up: once
 * here when respawn() itself runs the gate, and once by
 * tasks/execution/ExecutionApprovalDecision.ts's approve-execution handler when it records the approval
 * fingerprint for a blocked 'respawn' operation (Issue #328 eighth-round
 * review finding 2) — a second, slightly-different reimplementation at the
 * approval site is exactly how this class of bug (module doc comment above)
 * keeps recurring, so both call this one function.
 *
 * Mirrors the per-pane worker-type fallback restorePaneLayout()/
 * setupSinglePane() below actually apply when respawning: the first pane
 * inherits `win.workerType` when it has no pane-level override, every other
 * pane has none unless explicitly set.
 */
export function buildRespawnManifestInput(win: Pick<Window, 'serverName' | 'workerModel' | 'workerType' | 'paneLayout'>): RespawnManifestInput {
  if (win.paneLayout) {
    const firstPaneIndex = win.paneLayout.panes[0]?.index;
    return {
      serverName: win.serverName,
      workerModel: win.workerModel,
      panes: win.paneLayout.panes.map((pane) => ({
        index: pane.index,
        workerType: pane.workerType || (pane.index === firstPaneIndex ? win.workerType : null),
      })),
    };
  }
  return {
    serverName: win.serverName,
    workerModel: win.workerModel,
    panes: [{ index: 0, workerType: win.workerType }],
  };
}

interface SupervisionContext {
  supervise: boolean;
  taskId: number | null;
  unitId: number | null;
  windowId?: number;
  /** The task run that launches; null for a window of no task. */
  runId: number | null;
}

/** What a worker pane is started with by a respawn: the conversation id (null = a fresh start) and whether to resume it, start it under the same id, or attach to the daemon holding it. */
interface AgentLaunchPlan {
  sessionId: string | null;
  conversation: RespawnConversation;
  /** The short id `claude attach` takes, when `conversation` is `attach` (#639). */
  attachId?: string | null;
  /** Instead of what the strategy would build. */
  launch?: ProgramLaunch;
  configDir?: string | null;
  configDirExplicit?: boolean | null;
  /** Why the daemon check could not be asked (`unknown`): logged once by the caller, never swallowed silently. */
  daemonCheckUnknownReason?: string | null;
}

export interface RespawnResult {
  tmuxTarget: string;
  /** What of the saved pane layout did not come back; left out when all of it did. */
  notRestored?: string[];
}

export interface RespawnOptions {
  skipAgentLaunch?: boolean;
  gateAlreadyEnforced?: boolean;
  inLockGate?: (freshServer: ServerConfig) => void;
  /** The caller already holds the thread gate of the window's task. */
  threadGateHeld?: boolean;
}

export class WindowRespawnService {

  constructor(
    private windowRepo: IWindowRepository,
    private muxDriverRegistry: MuxDriverRegistry,
    private sessionStrategyFactory: ISessionStrategyFactory,
    private taskRepo: ITaskRepository,
    private unitRepo: IUnitRepository,
    private supervisorRegistry: SupervisorRegistry,
    // projectServerRepo/transportFactory are required, not optional: making
    // them optional previously let respawn() silently skip containment
    // verification whenever a caller forgot to wire them in, even for a
    // project that has an allowedRoot configured — a forgotten-wiring bug
    // would look identical to the legitimate "no boundary configured" case
    // (Issue #27 review Minor finding). They must always be supplied; the
    // only remaining skip path is resolveAllowedRoot() returning null
    // because the *project* has no projectServer.workingDirectory, which is
    // a real "no boundary to enforce" case, not a missing dependency.
    private projectServerRepo: IProjectServerRepository,
    // Required for the same reason projectServerRepo is: resolveExecutionManifest()
    // needs it to resolve project.defaultUnitId / project.defaultBranch the
    // same way ExecuteTaskUseCase/TaskRestoreService do (Issue #328
    // fifth-round review) — without it this service could not fix the gap
    // where a task with no unitId override resolved its Unit differently
    // here (task.unitId directly, ignoring the project default) than every
    // other execution entry point.
    private projectRepo: IProjectRepository,
    private transportFactory: TransportFactory,
    // logRepo is required for the same reason projectServerRepo/transportFactory
    // are (see comment above): the untrusted-input execution gate (Issue #328)
    // must log its blocks the same way ExecuteTaskUseCase/TaskRestoreService
    // do, and making it optional would let a caller silently skip that record.
    private logRepo: IExecutionLogRepository,
    // Required for the same reason projectServerRepo/transportFactory/logRepo
    // are (see comments above): resolveExecutionManifest() needs these to
    // resolve the `sidekick` manifest field the same way PhaseLoopRunner
    // resolves it for an actual run (Issue #328 sixth-round review) — without
    // them the manifest this service hashes would silently omit that field
    // instead of failing to compile.
    private unitTypeLoader: UnitTypeLoader,
    private sidekickLoader: SidekickPackageLoader,
    // Required for the same reason unitTypeLoader/sidekickLoader are (see
    // comments above): resolveExecutionManifest() needs these to resolve
    // the `server.type`/`host`/`agentPort`/`sshHost` and
    // `secrets.namesDigest` manifest fields the same way every other
    // execution entry point does (Issue #328 tenth-round review).
    private serverRepo: IServerRepository,
    private projectSecretRepo: SqliteProjectSecretRepository,
    // Shared task-events EventEmitter (Issue #328 fifteenth-round review) —
    // the SAME instance ExecuteTaskUseCase is constructed with, required for
    // the same reason logRepo is (see its own comment above): a
    // pending_approval block enforceExecutionGate() records must reach
    // buildServer.ts's NotificationBus/push bridges, which subscribe to
    // THIS emitter's 'log' event, not to logRepo.append() rows directly. See
    // AppendLog.ts's appendLogAndEmit() doc comment.
    private events: EventEmitter,
    // Issue #28 Phase A後半: the sole task-pane env builder — see
    // TaskPaneEnvironmentService's own doc comment. respawn()'s
    // window-(re)creation calls (both branches — session exists or not) and
    // resumeLegacySession() all go through this now; a plain (non-task)
    // window respawn instead falls back to TmuxClient.uiTokenEnv() (see
    // resolveRespawnEnv() below).
    private paneEnvService: TaskPaneEnvironmentService,
    // Issue #29 review (7th pass), Important finding 1: the SAME
    // per-server-name mutex `modules/servers/routes.ts`'s PUT handler and
    // `modules/tmux/routes/sessions.ts`'s manual window/pane routes already
    // serialize the isolation false->true transition against (see that
    // mutex's own doc comment) — required (placed before the optional
    // sessionCaptureService below, not after, so it stays a required
    // parameter), so respawn()/resumeLegacySession() can never build a
    // window env from a `server` a concurrent transition has already
    // superseded. See ServerIsolationLock's doc comment in WindowRotation.ts.
    private serverIsolationMutex: KeyedMutex,
    // Issue #29 Step 3a: same flag ExecuteTaskUseCase/PhaseLoopRunner/
    // TaskRestoreService are constructed with — enforceExecutionGate() below
    // needs it for resolveEffectiveInputPolicy(). Placed before the optional
    // sessionCaptureService (required params must precede optional ones).
    private scopedAuthEnabled: boolean,
    private uiTokenEnvFn: (server: ServerConfig) => Record<string, string>,
    private harnessPrefix: string,
    // Asked before a conversation is resumed whether it exists (#542); required so a respawn can never skip the check by a forgotten wiring.
    private conversationProbe: ConversationProbe,
    // Asked before a Claude conversation is opened whether the Claude Code daemon holds it (#639); required for the same reason conversationProbe is.
    private daemonSessionChecker: DaemonSessionChecker,
    // Serializes a start of a task's window against archiving its thread. Required: a forgotten wiring would let a start race an archive.
    private threadGate: ThreadGate,
    // Refuses to bring a window back into a folder being removed, and keeps its folders while it is brought back.
    private folders: Pick<FolderGuard, 'resuming'>,
    private sessionCaptureService?: SessionCaptureService,
    // The waits of the post-launch verification, injectable for tests (production uses a real timer).
    private verifySleep?: (ms: number) => Promise<void>,
  ) {}

  private get serverIsolationLock(): ServerIsolationLock {
    return { serverIsolationMutex: this.serverIsolationMutex, serverRepo: this.serverRepo };
  }

  private resolveDriver(server: Pick<ServerConfig, 'defaultMux'>): IMuxClient {
    return this.muxDriverRegistry.resolve(server);
  }

  async respawn(windowId: number, server: ServerConfig, opts?: RespawnOptions): Promise<RespawnResult> {
    const win = this.windowRepo.findById(windowId);
    if (!win) throw new Error('Window not found');
    if (win.taskId === null) return this.respawnLocked(windowId, server, opts);
    // A batch works in the sub-thread's folder: nothing else is brought up beside it.
    assertNotOwnedByBatch(win.taskId, this.taskRepo.batchOwner(win.taskId));
    if (opts?.threadGateHeld) return this.respawnLocked(windowId, server, opts);
    return this.threadGate.withActive(win.taskId, () => this.respawnLocked(windowId, server, opts));
  }

  private async respawnLocked(windowId: number, server: ServerConfig, opts?: RespawnOptions): Promise<RespawnResult> {
    const win = this.windowRepo.findById(windowId);
    if (!win) throw new Error('Window not found');
    // Every conversation this window would resume goes through the one gate, and cannot change hands while it is made.
    const task = win.taskId !== null && isPrimaryTaskWindow(win) ? this.taskRepo.findById(win.taskId) : null;
    const ids = [win.agentSessionId ?? task?.agentSessionId, ...(win.paneLayout?.panes.map((pane) => pane.agentSessionId) ?? [])];
    const saved = [win.workingDirectory, ...(win.paneLayout?.panes.map((pane) => pane.workingDirectory) ?? []), task?.worktreePath];
    return this.folders.resuming(server.name, saved, () => this.sessionStrategyFactory.conversations.launching(
      { ids, windowId }, (held) => this.respawnHeld(windowId, server, held, opts),
    ));
  }

  private async respawnHeld(windowId: number, server: ServerConfig, held: HeldConversation | null, opts?: RespawnOptions): Promise<RespawnResult> {
    const win = this.windowRepo.findById(windowId);
    if (!win) throw new Error('Window not found');
    // A run of the new execution system is left alone before the host or the window is looked at.
    let task: Task | null = null;
    if (win.taskId !== null) {
      task = this.taskRepo.findById(win.taskId);
      if (task) assertLegacyContinuation(task);
    }
    // Before the window is destroyed or any row changes: what a host that starts a worker as a program (Windows, #371) cannot restore keeps the window as it is.
    this.assertRespawnable(win, server);

    // Validated once here for a fast, early failure on an obviously-corrupt
    // row — the ACTUAL session/window names `rotate` below acts on are
    // re-read fresh from the DB inside the lock (see the comment on that
    // re-read for why: this initial `win` snapshot can go stale while this
    // call sits queued behind another rotation for the same task).
    if (!win.tmuxTarget.split(':')[1]?.split('.')[0]) throw new Error(`Invalid tmuxTarget: ${win.tmuxTarget}`);

    // The owning task is resolved above; run the untrusted-input execution
    // gate (Issue #328) before touching tmux or the DB at all — respawn()
    // relaunches a worker exactly like ExecuteTaskUseCase.execute()/
    // TaskRestoreService.restore() do, so an untrusted task that was denied
    // or is pending approval must not be able to resume via respawn (used by
    // both POST /api/windows/:id/respawn and the recover-session fallback in
    // tasks/routes.ts). Windows with no taskId (plain terminals, non-task
    // windows) have no Task.inputTrust to check, so they respawn unchanged.
    // enforceExecutionGate() resolves the Unit itself (via
    // resolveExecutionManifest, same as every other entry point) and returns
    // the resolved id for reuse in the supervision context below — it used
    // to be resolved separately here from task.unitId alone, which silently
    // skipped the project.defaultUnitId fallback every other entry point
    // applies (Issue #328 fifth-round review).
    let unitId: number | null = null;
    let respawnBaseBranch: string | null | undefined;
    // A respawn continues the run the task is on now; a session that starts later does not move it.
    const taskRun = task ? this.taskRepo.continueRun(task.id) : null;
    if (task && !opts?.gateAlreadyEnforced) {
      // Issue #63: detect and persist baseBranch before the gate so the
      // fingerprint matches the approval screen's detection.
      const rspProjectServer = this.projectServerRepo.find(task.projectId, server.name);
      const rspProject = this.projectRepo.findById(task.projectId);
      if (!resolveBaseBranch(task, rspProjectServer, rspProject)) {
        respawnBaseBranch = await resolveAndDetectBaseBranch(
          task, rspProjectServer, rspProject,
          this.transportFactory.getTransport(server), rspProjectServer?.workingDirectory || null,
        );
        if (respawnBaseBranch) {
          this.taskRepo.update(task.id, { baseBranch: respawnBaseBranch });
          task.baseBranch = respawnBaseBranch;
        }
      }
      unitId = this.enforceExecutionGate(task, server, taskRun!, 'respawn', windowId, buildRespawnManifestInput(win), respawnBaseBranch);
    }

    // Issue #274 / #540: duplicate session detection — the conversation this
    // window will resume (win.agentSessionId, which is what the launch of its
    // first pane resumes) must not already be running in a DIFFERENT window of
    // the task. A window with no session of its own falls back to the task's
    // session only when it is the task's primary window; any other window has
    // nothing to collide with. Known limit, older than #540 and left as is: a
    // window with several panes is checked for this one session only, not for
    // the conversation of each pane.
    if (task) {
      const ownSessionId = win.agentSessionId ?? (isPrimaryTaskWindow(win) ? task.agentSessionId : null);
      if (ownSessionId) {
        const running = await this.findRunningSessionForTask(task.id, ownSessionId, server.name);
        if (running && running.windowId !== windowId) {
          throw new DuplicateAgentSessionError(running.windowId, ownSessionId);
        }
      }
    }

    // Whether `win` is the task's PRIMARY worker window — the only window a
    // task token generation is bound to (Issue #28 third-party review
    // finding: a secondary window, added via POST /api/tasks/:id/windows,
    // must never rotate or revoke that token — see isPrimaryTaskWindow's doc
    // comment on windows/Window.ts). `task` is required in addition to the
    // window-row check: a window whose owning task was deleted (task is
    // null) has nothing to rotate either.
    const isPrimary = task !== null && isPrimaryTaskWindow(win);

    // Issue #471: resolve MCP blocking for this window.
    // Use win.isPrimary directly (not the token-scoped `isPrimary` above)
    // so a window whose task was deleted still triggers fail-closed blocking.
    // When taskId is set but the task row is gone, treat it as 'unknown'
    // (fail-closed) rather than null (no task → no block).
    const mcpLinkedTask: { executionAllowed: boolean } | null | 'unknown' =
      win.taskId === null
        ? null
        : task === null
          ? 'unknown'
          : task.inputTrust !== 'untrusted'
            ? { executionAllowed: true }
            : (() => { try { return { executionAllowed: this.isTaskExecutionAllowed(task, server.name) }; } catch { return 'unknown' as const; } })();
    const blockMcp = shouldBlockMcp({ isPrimary: win.isPrimary, linkedTask: mcpLinkedTask });

    // Resolve and verify every working directory this respawn will `cd`
    // into before touching tmux or the DB at all. Containment verification
    // used to run per-pane inside restorePaneLayout/setupSinglePane, i.e.
    // after the existing window had already been killed, its replacement
    // created, and tmuxTarget persisted — a rejection at that point left a
    // killed window, an empty replacement, and an updated DB row with
    // nothing to show for it (Issue #27 review: destructive half-applied
    // respawn). Resolving here means a rejection throws before any of that
    // happens, leaving the original window and DB row untouched.
    const allowedRoot = this.resolveAllowedRoot(win, server.name);
    const resolvedCwds = await this.resolveAllCwds(server, win, allowedRoot);

    // The conversation each pane resumes is looked for on the host here too, before anything is destroyed: one that cannot be told
    // stops the respawn with its reason, and one that was never written is started fresh under the same id (#542).
    const launchPlan = opts?.skipAgentLaunch ? null : await this.planAgentLaunches(server, win, windowId);
    if (held && launchPlan) await this.useHeldLaunch(launchPlan, held);
    this.logDaemonCheckUnavailable(launchPlan, taskRun, unitId);

    const resumeEnv: Record<string, string> = {};
    if (server.type === 'local' && !this.startsWorkerAsProgram(server) && launchPlan) {
      if (launchPlan.single?.configDir && launchPlan.single.configDirExplicit === true) resumeEnv.AZITO_RESUME_CLAUDE_CONFIG_DIR = launchPlan.single.configDir;
      for (const [index, plan] of launchPlan.panes) {
        if (plan.configDir && plan.configDirExplicit === true) resumeEnv[`AZITO_RESUME_CLAUDE_CONFIG_DIR_${index}`] = plan.configDir;
      }
    }

    const supervise = shouldSupervise(server.type, win.windowType, windowKindOf(win));
    // task/unitId already resolved above for the execution gate — reused
    // here instead of re-querying the repositories a second time.
    const supervision: SupervisionContext = { supervise, taskId: win.taskId, unitId, windowId, runId: taskRun?.runId ?? null };

    // A host that starts a worker as a program (Windows) gets it as the first pane of the window created below: argv and directory are
    // decided here, before anything is destroyed, and nothing is typed into a shell or replaced afterwards.
    let respawnProgram: PaneProgram | undefined;
    if (this.startsWorkerAsProgram(server) && win.workerType && !opts?.skipAgentLaunch) {
      if (supervise) throw new Error(`A worker started as a program cannot run under a supervisor (${server.name}).`);
      const single = launchPlan?.single;
      const launch = single?.launch ?? this.sessionStrategyFactory.create(win.workerType).buildRespawnLaunch(single?.sessionId ?? null, win.workerModel, null, blockMcp, win.messagingEnabled === true, single?.conversation, single?.attachId ?? null, this.launchTarget(server, win));
      // A window whose launch cannot be rebuilt (a custom command is not stored, so a generic worker has none) would be destroyed and
      // recreated as a bare shell with nothing started: refused before anything is touched.
      if (!launch) {
        throw new HostProfileError('unsupported_os', `Respawning a window with a ${win.workerType} worker is not available on Windows hosts: its command is not stored, so the worker cannot be started again with the new window.`);
      }
      respawnProgram = await programFor(launch, resolvedCwds.singleCwd, () => this.transportFactory.getFileOps(server), (spec) => this.transportFactory.getTransport(server).run(spec));
    }

    // Window-generation point for this window: EITHER branch below actually
    // (re)creates the window that becomes the respawned pane (unlike
    // ExecuteTaskUseCase's throwaway-session-then-real-window split, respawn
    // has no separate bootstrap step — whichever tmux call runs here IS the
    // respawn target). Only the task's PRIMARY worker window rotates its
    // task token via TaskPaneEnvironmentService (createRotatedWindow, which
    // also rolls the new generation back on a creation failure — whether
    // thrown or resolved with a non-zero exit code, see WindowRotation.ts);
    // a secondary task window gets a masked-only env (buildEnvForSecondaryWindow
    // — never a task token, never rotates/revokes) and a plain (non-task)
    // window keeps getting the legacy default UI-token env instead — neither
    // has a generation to roll back (Issue #28 design v3 §3/§5 only scope
    // task panes; the third-party review's multi-window finding further
    // scopes the token itself to the primary window alone — see
    // isPrimaryTaskWindow's doc comment). The rotation itself only happens
    // once the old window's demise is confirmed above, so the primary pane
    // is never left holding a revoked token for a window that, in fact,
    // survived the kill attempt.
    //
    // The whole listSessions -> confirm-kill -> rotate-token -> create ->
    // pane-restore -> final-persist span runs INSIDE ONE per-task lock
    // callback when this window belongs to a task (Issue #28 third-party
    // review, design v3 §2 — see runExclusiveForTask's doc comment in
    // WindowRotation.ts). This used to be split: session/window liveness was
    // read ONCE, before the lock was even queued for, and pane restoration
    // ran AFTER the lock released — Phase C round-4 review, Important
    // finding. Two concrete bugs came from that split:
    //   1. TOCTOU on `windowAlive` — a second respawn queued behind this one
    //      still decided "is the old window alive?" from a snapshot taken
    //      before EITHER call started. Concretely: call A creates its new
    //      window and persists it; call B, still holding its stale
    //      `windowAlive=false` from before A ran, skips confirmOldWindowGone
    //      entirely (nothing to kill, as far as B's stale snapshot is
    //      concerned) and creates its own window anyway — but
    //      createRotatedWindow's buildEnvForNewWindow ALWAYS revokes the
    //      task's current generation when issuing a new one, so B's rotation
    //      revokes A's still-live window's token without ever killing that
    //      window. A's pane is now orphaned: alive, unreachable via the API,
    //      and holding a dead credential.
    //   2. Pane restoration racing the NEXT queued rotation — with restore
    //      outside the lock, call B's rotate() (queued behind A) could start
    //      as soon as A's rotate() resolved, while A's own restorePaneLayout/
    //      setupSinglePane was still sending keys into A's pane.
    // Re-reading session/window state HERE (fresh, at the moment this
    // specific queued turn actually runs) and moving pane restoration inside
    // the same lock callback closes both gaps: every respawn for a task now
    // owns the window's entire kill-through-restore lifecycle atomically
    // before the next queued rotation for that task can begin. A window with
    // no owning task has no generation to protect and no concurrent rotation
    // to race, so it still runs unlocked.
    const run = async (): Promise<{ tmuxTarget: string; notRestored: string[]; verifyPaneHandle: PaneHandle | null; respawnServer: ServerConfig }> => {
      // A run may have started while this waited for the lock: its window must not be taken down for the earlier one.
      if (taskRun) this.assertNotReplaced(taskRun);
      // Re-read the window's CURRENT tmuxTarget from the DB inside the lock
      // (mirrors ExecuteTaskUseCase's `currentTask` re-read — see its own
      // comment on the TOCTOU this closes): a prior queued rotation for this
      // task may have already replaced this window's session/window name by
      // the time this turn actually runs, and `win` (captured once, before
      // this call was even queued) would not reflect that.
      const currentWin = this.windowRepo.findById(windowId);
      if (!currentWin) throw new Error('Window not found');
      const curParts = currentWin.tmuxTarget.split(':');
      const sessionName = curParts[0];
      const windowPart = curParts[1]?.split('.')[0];
      if (!windowPart) throw new Error(`Invalid tmuxTarget: ${currentWin.tmuxTarget}`);
      // The name the re-created window is opened with. tmux: the window part is the name. misao: it is the
      // window id, which a new window cannot reuse — the row's label (its display name) is carried over.
      // The window is re-created in the mux it lived in (its row's kind), not the server's default mux.
      const windowKind = windowKindOf(currentWin);
      const openName = windowKind === 'misao'
        ? (windowDisplayName(currentWin) ?? (task ? `${taskResourceName(task.id)}-w${windowId}` : `win-w${windowId}`))
        : windowPart;

      // Issue #29 review, 14th pass, Important finding 1: the per-server
      // isolation lock is now acquired — and `server`'s snapshot verified
      // against the freshly re-read row — BEFORE the old window is killed,
      // not after. This used to list sessions and run confirmOldWindowGone
      // (which KILLS the old window) against the `server` argument from
      // before this call was even queued for the lock, and only reached the
      // lock+snapshot-check afterwards, inside createRotatedWindow/
      // createSecondaryWindow/createPlainWindow — so a mismatch (isolation
      // flipped, connection info swapped mid-flight) aborted AFTER the old
      // window was already dead, leaving the Window row pointing at a
      // now-killed target with no replacement ever created. `withServerLock`
      // performs the lock+refetch+snapshot-check first; the kill, the
      // create-vs-createSession decision (via `doCreate`, which re-lists
      // sessions again from `freshServer` — Issue #29 review, 9th pass,
      // Important finding 2, still honored here), and the window creation
      // itself all run inside its callback, against the SAME `freshServer`
      // row throughout.
      let createdViaNewSession = false;
      const {
        newName,
        windowEnv: createdWindowEnv,
        tokenId,
        server: respawnServer,
        ref,
      } = await withServerLock(this.serverIsolationLock, server, true, async (freshServer) => {
        // Issue #29 Step 3a review round, Important finding 2: re-verify the
        // untrusted-execution gate against `freshServer` — re-read once this
        // lock is actually acquired — BEFORE confirmOldWindowGone below kills
        // the existing primary window, not after. This used to run only
        // inside createRotatedWindowInLock's preCheck, which fires
        // immediately before the new window's task token/env is built —
        // i.e. AFTER the old window was already destroyed. A downgrade
        // discovered there still aborted the respawn, but by then the task's
        // only working pane was already gone: the caller was left at
        // pending_approval with no window at all, instead of the still-live
        // pre-respawn window an in-lock block is supposed to leave
        // untouched. Moving the same check here means a downgrade aborts
        // before anything is torn down.
        if (isPrimary && opts?.inLockGate) {
          // Caller-provided gate (e.g. follow_up / resume) — delegates
          // the in-lock re-verification to the caller so it can use the
          // correct operation and manifest. If it throws (e.g.
          // ExecutionGatePendingApprovalError), the exception propagates
          // and the window is NOT killed or recreated.
          opts.inLockGate(freshServer);
        } else if (isPrimary) {
          // Default respawn reverification: 'continuation' — a respawn
          // resumes a task whose working directory a past execute()/
          // restore() already populated — it never distributes anything
          // itself.
          // Issue #274 review: when gateAlreadyEnforced the OUTER
          // enforceExecutionGate was correctly skipped (caller already
          // ran it), but this IN-LOCK re-verification must still run —
          // state may have changed between the caller's gate and lock
          // acquisition. unitId may be null when the outer gate was
          // skipped, so resolve it from the manifest.
          const { manifest, unit: freshUnit, projectServer: freshProjectServer } = resolveExecutionManifest(task!, {
            unitRepo: this.unitRepo,
            projectRepo: this.projectRepo,
            projectServerRepo: this.projectServerRepo,
            serverRepo: this.serverRepo,
            projectSecretRepo: this.projectSecretRepo,
            unitTypeLoader: this.unitTypeLoader,
            sidekickLoader: this.sidekickLoader,
          }, 'continuation', buildRespawnManifestInput(currentWin), freshServer.name, respawnBaseBranch);
          const lockUnitId = unitId ?? freshUnit?.id ?? null;
          reverifyExecutionGateInLock(
            { taskRepo: this.taskRepo, logRepo: this.logRepo, events: this.events },
            task!,
            lockUnitId,
            { operation: 'respawn', run: taskRun! },
            freshProjectServer,
            freshServer,
            this.scopedAuthEnabled,
            hashExecutionManifest(manifest),
            windowId,
          );
        }

        const driver = this.resolveDriver(freshServer);
        const workspaces = await driver.listWorkspaces(freshServer);
        // Only a workspace of the window's own mux counts (a same-named session of the other mux is another one).
        const workspace = workspaces.find((s) => s.name === sessionName && (s.kind ?? windowKind) === windowKind);
        const workspaceExists = workspace !== undefined;
        const oldRef = windowRefOf(currentWin, windowKind);
        // misao: the window id (mux_ref) decides, in whichever workspace the window is now; the
        // window part of tmux_target is an id there, not a name. tmux matches the name in its session.
        const windowAlive = windowKind === 'misao'
          ? await driver.windowExists(freshServer, oldRef)
          : workspaceExists && (workspace?.windows.some((w: { name: string }) => w.name === windowPart) ?? false);

        await confirmOldWindowGone(
          driver,
          freshServer,
          windowAlive ? { kind: 'window', ref: oldRef } : null,
          isPrimary ? task!.id : null,
        );

        createdViaNewSession = !workspaceExists;
        const doCreate = async (fs: ServerConfig, env: Record<string, string>) => {
          const createDriver = this.resolveDriver(fs);
          // The gate was verified for `fs` just before this: a Claude worker is about to be started in the new window (as its program, or
          // typed into its shell below), so the host's Claude Code settings are prepared before the window exists. Only for a task's window:
          // a window that is not a task's (Add Window) is looked at by a person, who can accept the dialog.
          if (!opts?.skipAgentLaunch && task && this.launchesClaude(win)) await this.prepareClaudeLaunchFor(fs, taskRun!, unitId);
          const freshWorkspaces = await createDriver.listWorkspaces(fs);
          const freshWorkspaceExists = freshWorkspaces.some((s) => s.name === sessionName && (s.kind ?? windowKind) === windowKind);
          createdViaNewSession = !freshWorkspaceExists;
          try {
            if (!freshWorkspaceExists) {
              const opened = await createDriver.openWorkspace(fs, sessionName, { windowName: openName, exactName: true, extraEnv: { ...env, ...resumeEnv }, kind: windowKind, ...(respawnProgram ? { program: respawnProgram } : {}) });
              return { result: opened.result, windowName: opened.ref.window, ref: opened.ref };
            }
            const opened = await createDriver.openWindow(fs, sessionName, openName, { exactName: true, extraEnv: { ...env, ...resumeEnv }, kind: windowKind, ...(respawnProgram ? { program: respawnProgram } : {}) });
            return { result: opened.result, windowName: opened.ref.window, ref: opened.ref };
          } catch (err) {
            // The old window is already gone when the program cannot be started (on a POSIX host a failed line leaves the shell, so the window stays).
            if (!respawnProgram) throw err;
            throw new Error(`The program ${respawnProgram.argv[0]} could not be started in the recreated window (is it installed, and found through PATH / PATHEXT?); the old window is already gone: ${err instanceof Error ? err.message : String(err)}`);
          }
        };

        if (isPrimary) {
          // No preCheck here — the same reverify already ran above, before
          // confirmOldWindowGone, against this same `freshServer` snapshot
          // (see the comment at the top of this lock callback).
          const created = await createRotatedWindowInLock(this.paneEnvService, freshServer, task!, 'respawn_create_failed', doCreate);
          return { newName: created.windowName, windowEnv: created.env, tokenId: created.tokenId as number | null, server: created.server, ref: created.ref };
        } else if (task) {
          const created = await createSecondaryWindowInLock(this.paneEnvService, freshServer, task, doCreate);
          return { newName: created.windowName, windowEnv: created.env, tokenId: null as number | null, server: created.server, ref: created.ref };
        } else {
          // Non-task window respawn — server-aware legacy default (Issue #29
          // review, Critical finding 1): withholds the token when the server
          // is declared isolated, same as the manual session/window/pane
          // routes. Goes through createPlainWindowInLock (Issue #29 review,
          // 9th pass, Important finding 1) so this branch also runs its
          // env-resolution -> create() span inside the same per-server
          // isolation lock as the primary/secondary branches, against the
          // freshly re-fetched `freshServer` row.
          const keys = (s: ServerConfig): Record<string, string> => ({ ...this.uiTokenEnvFn(s), ...(held?.forStep && ISOLATION_MASKED_ENV) });
          const created = await createPlainWindowInLock(keys, freshServer, doCreate);
          return { newName: created.windowName, windowEnv: created.env, tokenId: null as number | null, server: created.server, ref: created.ref };
        }
      });
      const windowEnv = Object.keys(resumeEnv).length ? { ...createdWindowEnv, ...resumeEnv } : createdWindowEnv;
      await sleep(createdViaNewSession ? 500 : 300);

      const restoreDriver = this.resolveDriver(respawnServer);
      const newRef: MuxRef = ref ?? { kind: windowKind, workspace: sessionName, window: newName };
      // tmux_target, mux_ref and (primary window) task.tmuxWindow all name the new window by the same
      // identity — for misao its window id, never the display name carried in the label.
      const baseTarget = muxWindowTarget(newRef);
      const dbTarget = baseTarget;
      const persistNewWindow = (wake: boolean): void => {
        this.windowRepo.update(windowId, {
          tmuxTarget: dbTarget,
          muxRef: newRef,
          ...(wake ? { sleeping: false } : {}),
        });
        if (task && isPrimary && task.tmuxWindow !== newRef.window) this.taskRepo.updateRun(taskRun!, { tmuxWindow: newRef.window });
      };

      // Pane restoration now runs INSIDE this same lock turn, before the
      // final persist below — see the design-rationale comment above this
      // function for the orphaning bug this ordering closes.
      //
      // Everything from here through the final persist is wrapped in
      // try/catch (Issue #28 third-party review Important finding): a
      // restore/resolve/launch failure AFTER the new window was already
      // created — and, for the primary window, its task token already
      // rotated — used to propagate straight out of run(), leaving that new
      // window alive and completely untracked (the DB row still points at
      // the OLD, already-killed tmuxTarget) and, for the primary window, its
      // freshly-issued generation neither killed nor revoked. Same
      // generation-leak shape resumeLegacySession()'s own rollback closes
      // (its doc comment above), applied here via the same
      // rollbackWindowReference helper: kill the just-created window, and
      // only revoke the generation once that kill is CONFIRMED (agent
      // transports resolve, not reject, on a failed kill — see
      // resolveKillOutcome's doc comment) — a still-alive orphan instead
      // gets its dbTarget persisted so it stays discoverable, exactly like
      // resumeLegacySession's onStillAlive branch. A non-primary window has
      // no generation to protect, so it only needs the kill + discoverability
      // half (no revoke call).
      let verifyPaneHandle: PaneHandle | null = null;
      let notRestored: string[] = [];
      try {
        if (opts?.skipAgentLaunch) {
          // Issue #274: only restore working directory, skip agent launch.
          // The caller (follow-up) will launch the agent itself.
          if (!win.paneLayout && resolvedCwds.singleCwd && !this.startsWorkerAsProgram(respawnServer)) {
            const paneId = await restoreDriver.resolvePane(respawnServer, newRef, 1);
            await restoreDriver.sendKeysToHandle(respawnServer, paneId, [await changeDirectoryLine(() => this.transportFactory.getFileOps(respawnServer), this.dialectOf(respawnServer), resolvedCwds.singleCwd), 'Enter']);
          } else if (win.paneLayout) {
            // Multi-pane: restore layout and cds, but no agent commands.
            notRestored = await this.restorePaneLayout(respawnServer, newRef, baseTarget, win.paneLayout, win, supervision, resolvedCwds.paneCwds, windowEnv, true);
          }
        } else if (win.paneLayout) {
          notRestored = await this.restorePaneLayout(respawnServer, newRef, baseTarget, win.paneLayout, win, supervision, resolvedCwds.paneCwds, windowEnv, false, blockMcp, launchPlan?.panes);
        } else if (!respawnProgram) {
          // (A worker started as a program is already the window's pane: there is nothing to type.)
          const paneId = await restoreDriver.resolvePane(respawnServer, newRef, 1);
          await this.setupSinglePane(respawnServer, paneId, baseTarget, win, supervision, resolvedCwds.singleCwd, blockMcp, launchPlan?.single ?? null);
          // Issue #639: a claude launch the CLI refused (a daemon-held conversation, a missing conversation) leaves the pane
          // silently back at a shell — say so in the log and the notification. Single-pane windows only; a layout restore
          // of several panes is the known limit this check does not cover. Reports only: nothing is rolled back, so a
          // misjudged "not running" cannot destroy a window whose worker was just slow to start. The check itself only
          // RECORDS the pane here: it runs after runExclusiveForTask has released the task lock (see below).
          if (win.workerType === 'claude' && task && unitId !== null) {
            verifyPaneHandle = paneId;
          }
        }
      } catch (err) {
        try {
          if (isPrimary && tokenId !== null) {
            await rollbackWindowReference(
              restoreDriver.closeWindow(respawnServer, newRef),
              this.paneEnvService,
              tokenId,
              'respawn_restore_failed_rollback',
              () => {},
              () => persistNewWindow(false),
            );
          } else {
            const outcome = await resolveKillOutcome(restoreDriver.closeWindow(respawnServer, newRef));
            if (!outcome.success) {
              persistNewWindow(false);
            }
          }
        } catch {}
        throw err;
      }

      persistNewWindow(true);
      // After pane restoration so every pane of the window (including the split ones) is labelled.
      await labelRegisteredWindow(restoreDriver, respawnServer, newRef, { windowId, ...(task ? { taskId: task.id } : {}) });

      this.reportLayoutFailures(notRestored, windowId, taskRun, unitId);
      return { tmuxTarget: dbTarget, notRestored, verifyPaneHandle, respawnServer };
    };

    const { tmuxTarget, notRestored, verifyPaneHandle, respawnServer: verifiedServer } = task ? await runExclusiveForTask(task.id, run) : await run();
    // Issue #639 post-launch verification: runs AFTER runExclusiveForTask has released the task lock — it waits up to
    // ~6s, which must not block this task's execute / follow-up / restore behind the lock, nor hold it while a DB
    // error could still close the window. Fire-and-forget: an exception (a vanished transport, an unreadable screen)
    // is logged, never propagated — the window is done and persisted either way.
    if (verifyPaneHandle !== null && task && unitId !== null) {
      void this.verifyWorkerStarted(verifiedServer, verifyPaneHandle, taskRun!, unitId).catch((err: unknown) => {
        console.error(`[WindowRespawnService] post-launch verification of task ${task.id} failed:`, err);
      });
    }
    return { tmuxTarget, ...(notRestored.length > 0 ? { notRestored } : {}) };
  }

  /**
   * Issue #274: Checks whether an agent process with the given
   * `agentSessionId` is already running in any window belonging to `taskId`
   * on `serverName`. Returns the window where it was found, or `null`.
   *
   * Used to prevent launching a duplicate session: follow-up and respawn
   * both call this before (re)creating a window.
   */
  async findRunningSessionForTask(
    taskId: number,
    agentSessionId: string,
    serverName: string,
  ): Promise<{ windowId: number; tmuxTarget: string; kind: MuxDriverKind } | null> {
    const windows = this.windowRepo.findByTask(taskId);
    const server = this.serverRepo.findByName(serverName);
    if (!server) return null;

    const driver = this.resolveDriver(server);
    const transport = this.transportFactory.getTransport(server);

    // Single process-list snapshot for the whole check — same approach as
    // WindowSessionResolver.detectWindowAgentProcess().
    let psEntries: ProcessEntry[];
    try {
      psEntries = await transport.listProcesses();
    } catch {
      return null;
    }

    for (const win of windows) {
      if (win.sleeping) continue;

      // Resolve pane PIDs for this window.
      const rootPids: number[] = [];
      try {
        const ref = win.muxRef ?? muxRefFromTmuxTarget(win.tmuxTarget);
        const panes = await driver.listPanesByRef(server, ref);
        for (const pane of panes) {
          const pid = await driver.panePidByHandle(server, pane.handle);
          if (pid !== null) rootPids.push(pid);
        }
      } catch {
        // Pane resolution failed — window is likely gone, skip it.
        continue;
      }

      if (rootPids.length === 0) continue;

      if (argsContainSessionId(psEntries, rootPids, agentSessionId)) {
        return { windowId: win.id, tmuxTarget: win.tmuxTarget, kind: windowKindOf(win) };
      }
    }

    return null;
  }

  /**
   * Issue #274: Wakes a sleeping window by calling respawn() with the
   * resolved server. This is the external entry point that
   * IPrimaryWindowWaker.wake adapts to, and its callers already hold the
   * thread gate of the task.
   */
  async wakeWindow(
    windowId: number,
    serverName: string,
    opts?: RespawnOptions,
  ): Promise<RespawnResult> {
    const server = this.serverRepo.findByName(serverName);
    if (!server) throw new Error(`Server ${serverName} not found`);
    return this.respawn(windowId, server, { ...opts, threadGateHeld: true });
  }

  /**
   * Runs the untrusted-input execution gate (Issue #328) for the task that
   * owns this window and, when it blocks, records the same log entry
   * ExecuteTaskUseCase.enforceExecutionGate()/TaskRestoreService.restore()
   * use, then throws before the caller proceeds to any tmux mutation.
   * Resolves the manifest (and the Unit it covers) itself via
   * resolveExecutionManifest() — same as those other two entry points —
   * and returns the resolved Unit id so the caller can reuse it for the
   * supervision context instead of re-resolving (or under-resolving:
   * this used to read `task.unitId` directly here, which skips the
   * project.defaultUnitId fallback every other entry point applies; Issue
   * #328 fifth-round review). Returns `null` when the task has no
   * resolvable Unit (e.g. task.unitId points at a deleted Unit) — the block
   * still throws in that case, it just has no unit to attach a log entry to.
   *
   * `operation`/`windowId` record WHICH blocked entry point this was, in
   * task.pendingOperation/pendingOperationWindowId, so the approval handler
   * (modules/tasks/execution/ExecutionApprovalDecision.ts's approve-execution) can resume the exact
   * operation a human approved (Issue #328 fourth-round review finding 2:
   * this method used to only call `taskRepo.updateStatus(..., 'pending_
   * approval')`, recording no operation at all — approving a blocked
   * respawn/legacy-recover then fell into the *other* gates' NULL-fallback
   * heuristic and silently resumed the wrong operation, e.g. resuming the
   * state machine instead of actually respawning the window). `windowId` is
   * only meaningful for `'respawn'` — resumeLegacySession() has no Window
   * row to record, so it always passes `null` (see Task.pendingOperation's
   * write-site catalogue).
   *
   * `respawnInput` (built by buildRespawnManifestInput() above from the
   * Window actually being respawned) is folded into the resolved manifest
   * before hashing so the fingerprint covers what THIS respawn will really
   * launch (target server, worker model, per-pane worker types) — not just
   * what task/Unit resolution alone would produce, which can diverge when a
   * stale Window still lives on a different server than the task now
   * resolves to (Issue #328 eighth-round review finding 2). Omitted (kept
   * `undefined`) for `'recover_session_legacy'`, which has no Window row and
   * whose target server already comes from the same resolveTaskServerName()
   * call the manifest itself uses (tasks/execution/ExecutionApprovalDecision.ts's approve-execution
   * dispatch), so there is nothing to diverge from.
   */
  private enforceExecutionGate(
    task: Task,
    server: ServerConfig,
    /** The run this goes on with: its gate notes and a block are written there. */
    run: RunRef,
    operation: 'respawn' | 'recover_session_legacy',
    windowId: number | null,
    respawnInput?: RespawnManifestInput,
    baseBranchOverride?: string | null,
  ): number | null {
    // `server` here is the ACTUAL server this respawn/legacy-recover will
    // run on (respawn()/resumeLegacySession() both resolve it from the
    // Window/task before calling in — see their call sites above) — not
    // necessarily the server the task itself resolves to (see
    // resolveExecutionManifest's `serverNameOverride` doc comment for why
    // the two can diverge and what happens if this override is dropped).
    // Passing it through is what makes checkExecutionGate below read the
    // input policy for the server respawn will really touch.
    // 'continuation': both `operation` values here ('respawn' and
    // 'recover_session_legacy') resume a task whose working directory a
    // past execute()/restore() already populated — neither distributes
    // anything itself.
    const { manifest, unit, projectServer } = resolveExecutionManifest(task, {
      unitRepo: this.unitRepo,
      projectRepo: this.projectRepo,
      projectServerRepo: this.projectServerRepo,
      serverRepo: this.serverRepo,
      projectSecretRepo: this.projectSecretRepo,
      unitTypeLoader: this.unitTypeLoader,
      sidekickLoader: this.sidekickLoader,
    }, 'continuation', respawnInput, server.name, baseBranchOverride);
    const unitId = unit?.id ?? null;
    const manifestHash = hashExecutionManifest(manifest);
    // Issue #29 Step 3a: `server` is the caller-resolved ACTUAL target
    // server for this respawn (see the comment on this method's `server`
    // param above) — same re-check every other entry point runs, see
    // resolveEffectiveInputPolicy's doc comment.
    const effective = resolveEffectiveInputPolicy(projectServer, server, this.scopedAuthEnabled);
    if (unitId !== null && effective.allowDegradedReason) {
      appendLogAndEmit(this.logRepo, this.events, run, unitId, 'command', {
        type: 'execution_policy_degraded',
        requestedPolicy: effective.requestedPolicy,
        effectivePolicy: effective.effectivePolicy,
        allowDegradedReason: effective.allowDegradedReason,
      });
    }
    const gate = checkExecutionGate(task, effective.effectivePolicy, manifestHash);
    if (gate.allowed) return unitId;

    if (unitId !== null) {
      appendLogAndEmit(this.logRepo, this.events, run, unitId, 'command', { type: 'execution_gate_blocked', reason: gate.reason });
    }
    if (gate.reason === 'pending_approval') {
      // Atomic compare-and-swap (Issue #328 review round fix 1): this used to
      // call the generic read-then-write `taskRepo.update(...)`
      // unconditionally — the same non-atomic gap ExecuteTaskUseCase's own
      // gate had before its fix, which could overwrite an already-recorded
      // block from a concurrently-blocked entry point (e.g. an execute()
      // racing this respawn for the same untrusted task) and corrupt
      // pendingOperationPriorStatus with 'pending_approval' itself.
      // `pendingOperationWindowId` is folded into the SAME atomic write
      // (recordExecutionGateBlock's `fields.pendingOperationWindowId`) rather
      // than a separate call, so the two never observably diverge. See
      // recordExecutionGateBlock's doc comment on ITaskRepository.
      const recorded = this.taskRepo.recordExecutionGateBlock(run, {
        pendingOperation: operation,
        priorStatus: task.status,
        manifestHash,
        pendingOperationWindowId: windowId,
      });
      // A 'status_change' entry, not just the 'command' entry above, is what
      // buildServer.ts's NotificationBus/push bridges turn into a live
      // browser notification (same reasoning as
      // ExecuteTaskUseCase.enforceExecutionGate / TaskRestoreService.restore
      // — see AppendLog.ts's appendLogAndEmit() doc comment). Before Issue
      // #328 fifteenth-round review this method recorded ONLY the 'command'
      // entry above — a respawn or legacy-recover blocked here left the task
      // at pending_approval with no notification ever reaching a human, the
      // one entry point that had never even attempted the status_change log
      // the other two entry points wrote (just to an unwired destination).
      // Only emitted when `recorded` is true — a no-op (already-blocked)
      // attempt must not re-notify a client that already saw the first
      // block's own 'status_change'.
      if (recorded) {
        if (unitId !== null) {
          appendLogAndEmit(this.logRepo, this.events, run, unitId, 'status_change', { status: 'pending_approval', operation });
        }
      } else if (unitId !== null) {
        appendLogAndEmit(this.logRepo, this.events, run, unitId, 'command', { type: 'execution_gate_already_pending', operation });
      }
      throw new ExecutionGatePendingApprovalError(task.id);
    }
    // 'denied': leave task status untouched — same rationale as the other
    // two enforcement sites (nothing to roll back, a human must change the
    // project server's input_policy before a retry can succeed).
    throw new ExecutionGateDeniedError(task.id);
  }

  /**
   * Issue #471: lightweight check whether a task's execution gate allows
   * running (for the MCP blocking decision in launch-agent). Unlike
   * enforceExecutionGate(), this does NOT throw, block the task, or log —
   * it only returns whether MCP should be unblocked. Returns `true` when
   * the gate allows (trusted / policy=allow / fingerprint match), `false`
   * when denied or pending approval, and `false` on any resolution error
   * (fail-closed).
   */
  isTaskExecutionAllowed(task: Task, serverName: string): boolean {
    try {
      const server = this.serverRepo.findByName(serverName);
      if (!server) return false;
      const { manifest, projectServer } = resolveExecutionManifest(task, {
        unitRepo: this.unitRepo,
        projectRepo: this.projectRepo,
        projectServerRepo: this.projectServerRepo,
        serverRepo: this.serverRepo,
        projectSecretRepo: this.projectSecretRepo,
        unitTypeLoader: this.unitTypeLoader,
        sidekickLoader: this.sidekickLoader,
      }, 'continuation', undefined, serverName);
      const manifestHash = hashExecutionManifest(manifest);
      const effective = resolveEffectiveInputPolicy(projectServer, server, this.scopedAuthEnabled);
      const gate = checkExecutionGate(task, effective.effectivePolicy, manifestHash);
      return gate.allowed;
    } catch {
      return false;
    }
  }

  /** Whether respawning `win` starts a Claude worker (the window's own, or one of its panes'). */
  private launchesClaude(win: Pick<Window, 'workerType' | 'paneLayout'>): boolean {
    return win.workerType === 'claude' || (win.paneLayout?.panes.some((pane) => pane.workerType === 'claude') ?? false);
  }

  /**
   * Issue #639: records why a daemon check could not be asked — once per respawn, in the execution log when the
   * window's task has a unit, on the console otherwise (a window with no task has no execution log to write to).
   */
  private logDaemonCheckUnavailable(launchPlan: { single: AgentLaunchPlan | null; panes: Map<number, AgentLaunchPlan> } | null, run: RunRef | null, unitId: number | null): void {
    if (!launchPlan) return;
    const reasons = [
      ...(launchPlan.single?.daemonCheckUnknownReason ? [launchPlan.single.daemonCheckUnknownReason] : []),
      ...[...launchPlan.panes.values()].flatMap((plan) => plan.daemonCheckUnknownReason ? [plan.daemonCheckUnknownReason] : []),
    ];
    if (!reasons.length) return;
    const reason = reasons.join('; ');
    if (run && unitId !== null) {
      appendLogAndEmit(this.logRepo, this.events, run, unitId, 'command', { type: 'daemon_check_unavailable', reason });
    } else {
      console.warn(`[WindowRespawnService] daemon_check_unavailable: ${reason}`);
    }
  }

  /**
   * Issue #639: after a claude launch line was typed into a pane, checks the worker actually came up — the CLI can
   * refuse a launch (a `--resume` of a daemon-held conversation, a missing conversation) and leave the pane silently
   * back at a shell. Reports only: nothing is killed, no status is changed, so a false "not running" leaves the
   * window exactly as it is. The pane screen's tail (the CLI's refusal message) goes into the execution log, and the
   * notification goes out through the status_change bridge with a NOTIFICATION-ONLY status (`worker_launch_failed`,
   * never a real task status — re-emitting the current one would re-announce "done" / "plan review" and so on).
   */
  private async verifyWorkerStarted(server: ServerConfig, handle: PaneHandle, run: RunRef, unitId: number): Promise<void> {
    const result: VerifyLaunchedResult = await verifyLaunchedWorker({
      driver: this.resolveDriver(server),
      server,
      handle,
      listProcesses: () => this.transportFactory.getTransport(server).listProcesses(),
      ...(this.verifySleep ? { sleep: this.verifySleep } : {}),
    });
    if (result.unverifiableReason) {
      appendLogAndEmit(this.logRepo, this.events, run, unitId, 'command', { type: 'worker_launch_unverified', reason: result.unverifiableReason });
      return;
    }
    if (result.running) return;
    const message = 'The claude worker did not come up after the respawn (the CLI likely refused the launch — see the pane for its message). The window was left as it is.';
    appendLogAndEmit(this.logRepo, this.events, run, unitId, 'command', { type: 'worker_launch_failed', message, ...(result.screenTail ? { screen: result.screenTail } : {}) });
    // Notification-only status_change: the task's actual status is never read nor changed here. The reason is a
    // short CODE, not this English sentence — the notification text is the frontend's i18n's job (#639 review round 2).
    appendLogAndEmit(this.logRepo, this.events, run, unitId, 'status_change', { status: 'worker_launch_failed', reason: 'not_running' });
  }

  /** Before a Claude worker is started on `server` (see {@link prepareClaudeLaunch}); reported in the execution log of the task's unit when there is one. */
  private async prepareClaudeLaunchFor(server: ServerConfig, run: RunRef, unitId: number | null): Promise<void> {
    await prepareClaudeLaunch(this.transportFactory.getTransport(server), (entry) => {
      if (unitId !== null) appendLogAndEmit(this.logRepo, this.events, run, unitId, 'command', entry);
    });
  }

  /**
   * Legacy recovery path for tasks that predate Window records (migration
   * 034): creates a fresh tmux window and launches `claude --resume
   * <agentSessionId>` directly, with no Window row involved — respawn()
   * doesn't apply here since there is no window to respawn. Lives on this
   * service (not inline in tasks/routes.ts, where it originated) so both
   * the recover-session route's fallback branch and the approve-execution
   * handler resuming a blocked 'recover_session_legacy' pendingOperation
   * share one implementation instead of two copies of the same tmux/
   * supervisor wiring drifting apart (Issue #328 fourth-round review).
   * Re-resolves the task from the DB itself (like respawn() does for its
   * window) rather than taking one as a parameter, so a caller can never
   * pass a stale object whose executionApprovedFingerprintHash predates a
   * just-recorded approval — see the matching fix in TaskRestoreService's
   * caller for the bug this pattern avoids.
   */
  async resumeLegacySession(taskId: number, server: ServerConfig): Promise<{ windowName: string }> {
    const task = this.taskRepo.findById(taskId);
    return this.threadGate.withActive(taskId, () => this.folders.resuming(
      server.name, [task?.worktreePath, task?.workingDirectory], () => this.resumeLegacySessionLocked(taskId, server),
    ));
  }

  private async resumeLegacySessionLocked(taskId: number, server: ServerConfig): Promise<{ windowName: string }> {
    const task = this.taskRepo.findById(taskId);
    if (task) assertLegacyContinuation(task);
    assertNotOwnedByBatch(taskId, this.taskRepo.batchOwner(taskId));
    // A task without a window record predates Windows support: there is no such task to recover on a host that starts a worker as a program.
    if (this.startsWorkerAsProgram(server)) {
      throw new HostProfileError('unsupported_os', 'Resuming a session of a task that has no window record is not available on Windows hosts: such tasks predate Windows support.');
    }
    if (!task) throw new Error(`Task ${taskId} not found`);
    const taskRun = this.taskRepo.continueRun(taskId);
    const legacySessionId = task.agentSessionId;
    if (legacySessionId) this.sessionStrategyFactory.conversations.assert({ ids: [legacySessionId], windowId: null });
    if (!legacySessionId) throw new Error(`Task ${taskId} has no agent session ID`);

    // Issue #63: same detection safety net as respawn().
    let legacyBaseBranch: string | null | undefined;
    const legacyPs = this.projectServerRepo.find(task.projectId, server.name);
    const legacyPj = this.projectRepo.findById(task.projectId);
    if (!resolveBaseBranch(task, legacyPs, legacyPj)) {
      legacyBaseBranch = await resolveAndDetectBaseBranch(
        task, legacyPs, legacyPj,
        this.transportFactory.getTransport(server), legacyPs?.workingDirectory || null,
      );
      if (legacyBaseBranch) {
        this.taskRepo.update(task.id, { baseBranch: legacyBaseBranch });
      }
    }
    const unitId = this.enforceExecutionGate(task, server, taskRun, 'recover_session_legacy', null, undefined, legacyBaseBranch);

    const tmuxSession = resolveMuxWorkspace(task.projectId, server.name, this.projectServerRepo);
    // Window generation point — rotates the task token via createRotatedWindow,
    // the same shared operation respawn()/execute()/followUp() use (Issue #28
    // third-party review finding 2): this used to call
    // paneEnvService.buildEnvForNewWindow() + tmux.createWindow() directly,
    // bypassing createRotatedWindow's rollback entirely — a createWindow that
    // resolved with a non-zero exit code (agent transport) was read as
    // success and the freshly-issued generation was never revoked. The whole
    // issue->create->launch->persist span below runs under a per-task lock
    // (design v3 §2 — see runExclusiveForTask's doc comment in
    // WindowRotation.ts) so a concurrent rotation for this task cannot
    // revoke this generation out from under it.
    const { windowName, verifyPaneHandle } = await runExclusiveForTask(taskId, async () => {
      this.assertNotReplaced(taskRun);
      const created = await createRotatedWindow(this.paneEnvService, this.serverIsolationLock, server, task, 'resume_legacy_create_failed', async (freshServer, env) => {
          const d = this.resolveDriver(freshServer);
          await this.prepareClaudeLaunchFor(freshServer, taskRun, unitId);
          const opened = await d.openWindow(freshServer, tmuxSession, taskResourceName(task.id), { extraEnv: env });
          return { result: opened.result, windowName: opened.ref.window, ref: opened.ref, label: opened.windowName ?? opened.ref.window };
        },
        true,
        // Issue #29 Step 3a review round, Important finding 1: re-verify the
        // untrusted-execution gate against `freshServer` — re-read once this
        // lock is actually acquired — before this legacy-recovery window's
        // task token/env is built, same as respawn()'s primary branch and
        // ExecuteTaskUseCase/TaskRestoreService already do. Without this, a
        // verification lapse (isolation doctor re-run, scoped auth toggled
        // off) discovered only while this call sat queued for the lock was
        // never observed — the outer enforceExecutionGate() call above ran
        // on the pre-lock snapshot and this path had no in-lock preCheck at
        // all, so a downgrade mid-wait still resumed the untrusted session
        // under the stale 'allow' decision. `respawnInput` is omitted (see
        // enforceExecutionGate's own doc comment: this operation has no
        // Window row to diverge from).
        (freshServer) => {
          // 'continuation': legacy session recovery resumes a task whose
          // working directory a past execute()/restore() already
          // populated.
          const { manifest, projectServer: freshProjectServer } = resolveExecutionManifest(task, {
            unitRepo: this.unitRepo,
            projectRepo: this.projectRepo,
            projectServerRepo: this.projectServerRepo,
            serverRepo: this.serverRepo,
            projectSecretRepo: this.projectSecretRepo,
            unitTypeLoader: this.unitTypeLoader,
            sidekickLoader: this.sidekickLoader,
          }, 'continuation', undefined, freshServer.name, legacyBaseBranch);
          reverifyExecutionGateInLock(
            { taskRepo: this.taskRepo, logRepo: this.logRepo, events: this.events },
            task,
            unitId,
            { operation: 'recover_session_legacy', run: taskRun },
            freshProjectServer,
            freshServer,
            this.scopedAuthEnabled,
            hashExecutionManifest(manifest),
            null,
          );
        },
      );
      // Issue #29 review (10th pass), Important finding 3: use the fresh
      // `server` row createRotatedWindow re-read and actually created the
      // window with — not the (possibly now-stale) `server` argument this
      // method was called with — for resolvePaneId/sendKeys/killWindow
      // below, same as respawn()'s other two branches already do.
      server = created.server;
      const legacyDriver = this.resolveDriver(server);
      const legacyRef: MuxRef = created.ref ?? { kind: legacyDriver.kind, workspace: tmuxSession, window: created.windowName };
      const windowTarget = muxWindowTarget(legacyRef);
      let verifyPaneHandle: PaneHandle | null = null;
      try {
        const paneId = await legacyDriver.resolvePane(server, legacyRef, 1);
        // Issue #639: this path is claude-only, so the daemon check is asked before the launch line is decided — a conversation
        // the Claude Code daemon holds is opened with `claude attach <id>`, everything else keeps `claude --resume <id>`. A
        // legacy task records no CLAUDE_CONFIG_DIR of its own, so the check runs against the host's default one. A host that
        // starts workers as programs (win32) skips the check deliberately — an npm claude there is a .cmd shim the CommandSpec
        // cannot spawn, so the check would only ever log `daemon_check_unavailable` on every recovery; the plain resume is kept.
        let resumeLaunch: WorkerLaunch;
        if (this.startsWorkerAsProgram(server)) {
          resumeLaunch = buildClaudeLaunch({ model: null, extraArgs: null }, task.agentSessionId);
        } else {
          const daemonVerdict = await this.daemonSessionChecker.check(server, legacySessionId, null);
          if (daemonVerdict.status === 'unknown') {
            if (unitId !== null) {
              appendLogAndEmit(this.logRepo, this.events, taskRun, unitId, 'command', { type: 'daemon_check_unavailable', reason: daemonVerdict.reason });
            } else {
              console.warn(`[WindowRespawnService] daemon_check_unavailable: ${daemonVerdict.reason}`);
            }
          }
          resumeLaunch = daemonVerdict.status === 'attach' ? buildClaudeAttachLaunch(daemonVerdict.attachId) : buildClaudeLaunch({ model: null, extraArgs: null }, task.agentSessionId);
        }
        const resumeCommand = renderLaunchLine({ ...resumeLaunch, env: undefined }, this.dialectOf(server));
        const isSupervised = shouldSupervise(server.type, 'agent', legacyRef.kind);
        if (isSupervised) {
          this.supervisorRegistry.clearExitMarker(server.name, windowTarget);
        }
        const sendCmd = isSupervised
          ? wrapWithSupervisor(resumeCommand, {
              server,
              dialect: this.dialectOf(server),
              childEnv: resumeLaunch.env,
              target: windowTarget,
              taskId: task.id,
              unitId: task.unitId ?? undefined,
              harnessPrefix: this.harnessPrefix,
              ...this.supervisorRegistry.issueLaunch({
                serverName: server.name,
                target: windowTarget,
                taskId: task.id,
                unitId: task.unitId ?? null,
                windowId: null,
                runId: taskRun.runId,
              }),
            })
          : renderLaunchLine(resumeLaunch, this.dialectOf(server));
        await legacyDriver.sendKeysToHandle(server, paneId, [sendCmd, 'Enter']);
        // Issue #639: same post-launch verification as respawn() — reports a refused launch, never tears anything
        // down. The check itself only RECORDS the pane here: it runs after runExclusiveForTask has released the
        // task lock (see below).
        verifyPaneHandle = paneId;
      } catch (err) {
        // resolvePaneId()/sendKeys() failing after createRotatedWindow already
        // succeeded used to leave an untracked window (tmuxWindow never
        // persisted) holding a live token generation — same generation-leak
        // shape as ExecuteTaskUseCase's worktree-failure rollback branches
        // (Issue #28 third-party review finding 2). Kill the just-created
        // window via rollbackWindowReference: only revoke the generation once
        // the kill is confirmed to have actually worked, and — the second-round
        // fix — when it DIDN'T work, persist `tmuxWindow` (onStillAlive) instead
        // of leaving the just-created window with no DB reference at all; a
        // still-live pane must both keep its valid token AND stay discoverable
        // for an operator to find and clean up. The original launch error is
        // what surfaces to the caller either way. Scoped to `created.tokenId`
        // (this specific generation), not the whole task — see
        // TaskPaneEnvironmentService.revokeGeneration's doc comment.
        try {
          await rollbackWindowReference(
            legacyDriver.closeWindow(server, legacyRef),
            this.paneEnvService,
            created.tokenId,
            'resume_legacy_launch_failed_rollback',
            () => {},
            () => {
              this.registerLegacyPrimaryWindow(task, server.name, legacyRef, created.label ?? created.windowName, unitId);
              this.taskRepo.updateRun(taskRun, { tmuxWindow: created.windowName });
            },
          );
        } catch {}
        throw err;
      }
      // The window's identity (its mux_ref) is saved with the task in one synchronous step: a `tmuxWindow` without a
      // primary row carrying the ref would be read as a tmux window by everything that reads stored data (#313).
      this.registerLegacyPrimaryWindow(task, server.name, legacyRef, created.label ?? created.windowName, unitId);
      this.taskRepo.updateRun(taskRun, { tmuxWindow: created.windowName });
      return { windowName: created.windowName, verifyPaneHandle };
    });
    // Issue #639 post-launch verification: runs AFTER runExclusiveForTask has released the task lock — its ~6s of
    // waits must not block this task's execute / follow-up / restore behind the lock. Fire-and-forget: an exception
    // is logged, never propagated — the window is done and persisted either way.
    if (verifyPaneHandle !== null && unitId !== null) {
      void this.verifyWorkerStarted(server, verifyPaneHandle, taskRun, unitId).catch((err: unknown) => {
        console.error(`[WindowRespawnService] post-launch verification of task ${task.id} failed:`, err);
      });
    }
    return { windowName };
  }

  /** Saves the primary window row of the window a legacy recovery created (the task had none), with its mux_ref. */
  private registerLegacyPrimaryWindow(task: Task, serverName: string, ref: MuxRef, label: string, unitId: number | null): void {
    for (const w of this.windowRepo.findByTask(task.id)) {
      if (w.ownerType === 'task' && w.isPrimary) this.windowRepo.remove(w.id);
    }
    const unit = unitId === null ? null : this.unitRepo.findById(unitId);
    this.windowRepo.add({
      ownerType: 'task',
      projectId: null,
      taskId: task.id,
      serverName,
      tmuxTarget: muxWindowTarget(ref),
      muxRef: ref,
      label,
      isPrimary: true,
      windowType: unit?.workerType ? 'agent' : 'terminal',
      workerType: unit?.workerType ?? null,
      workerModel: unit?.workerModel ?? null,
      agentSessionId: task.agentSessionId,
      launchCommand: null,
      workingDirectory: null,
      paneLayout: null,
      sleeping: false,
    });
  }

  /**
   * Resolves the project's configured working directory (the containment
   * boundary — see PathContainment.ts) for the window being respawned, or
   * `null` when it can't be determined. `null` means "no boundary to
   * enforce" and the caller must skip verification, same as
   * ExecuteTaskUseCase/TaskRestoreService do when a project has no
   * projectServer.workingDirectory configured — this must never be treated
   * as "verification failed" (Issue #27 review finding 1).
   */
  private resolveAllowedRoot(win: Window, serverName: string): string | null {
    let projectId = win.projectId;
    if (projectId === null && win.taskId !== null) {
      const task = this.taskRepo.findById(win.taskId);
      projectId = task?.projectId ?? null;
    }
    if (projectId === null) return null;
    return this.projectServerRepo.find(projectId, serverName)?.workingDirectory || null;
  }

  /**
   * Verifies `cwd` stays within `allowedRoot` and returns the resolved
   * (symlink-free) path to `cd` into — mirrors ExecuteTaskUseCase's TOCTOU
   * fix (Issue #27 review finding 2): using `cwd` again after verification,
   * instead of the resolved value this returns, would leave the same
   * symlink-swap window open. Skips (returns `cwd` unchanged) when
   * `allowedRoot` is unset — i.e. the project has no containment boundary
   * configured, not because a dependency is missing (both `transportFactory`
   * and `projectServerRepo` are required constructor dependencies).
   */
  private async resolveContainedCwd(server: ServerConfig, cwd: string, allowedRoot: string | null, label: string): Promise<string> {
    if (!allowedRoot) return cwd;
    return assertDirectoryContained(this.transportFactory.getFileOps(server), { target: cwd, allowedRoot }, label);
  }

  /**
   * Resolves and verifies every working directory a respawn will `cd` into,
   * up front — see the ordering comment in respawn(). Mirrors exactly what
   * restorePaneLayout/setupSinglePane used to compute inline, just moved
   * ahead of the kill/create/persist sequence; the per-pane "fail fast"
   * rationale (a rejected cwd aborts the whole respawn) is unchanged.
   */
  private async resolveAllCwds(
    server: ServerConfig,
    win: { workingDirectory: string | null; paneLayout: PaneLayout | null; workerType: string | null },
    allowedRoot: string | null,
  ): Promise<{ paneCwds: Map<number, string>; singleCwd: string | null }> {
    if (win.paneLayout) {
      const paneCwds = new Map<number, string>();
      for (const pane of win.paneLayout.panes) {
        const rawCwd = pane.workingDirectory || win.workingDirectory;
        if (rawCwd) {
          const cwd = await this.resolveContainedCwd(server, rawCwd, allowedRoot, 'pane working directory');
          paneCwds.set(pane.index, cwd);
        }
      }
      return { paneCwds, singleCwd: null };
    }
    // A window without an agent whose folder has gone since (a worktree taken away) is made again, where a window starts.
    const isGone = !!win.workingDirectory && !win.workerType && !!allowedRoot
      && !(await this.transportFactory.getFileOps(server).stat(await resolveShellDirectory(() => this.transportFactory.getFileOps(server), win.workingDirectory)));
    if (win.workingDirectory && !isGone) {
      const singleCwd = await this.resolveContainedCwd(server, win.workingDirectory, allowedRoot, 'window working directory');
      return { paneCwds: new Map(), singleCwd };
    }
    return { paneCwds: new Map(), singleCwd: null };
  }

  /** The shell of the server's panes: what the lines typed into them are written in. */
  private dialectOf(server: ServerConfig): ShellDialect {
    return shellDialectFor(this.transportFactory.hostProfileFor(server));
  }

  /** Whether a worker is started as a program by the mux (Windows) rather than by a line typed into the pane's shell. */
  private startsWorkerAsProgram(server: ServerConfig): boolean {
    return workerStartsAsProgram(this.transportFactory.hostProfileFor(server));
  }

  /**
   * A task's window is refused on a host that cannot run tasks yet. A host that starts a worker as a program opens its pane with the program and its directory, so there is no shell to type a
   * directory change into: a window with a worker restarts in its directory; a window with a saved pane layout (several panes), or a
   * plain shell with a directory to restore, cannot be restored there yet. Refused before the window is touched.
   */
  /** The pane that resumes a conversation this window holds is started with that conversation's own settings. */
  private async useHeldLaunch(plan: { single: AgentLaunchPlan | null; panes: Map<number, AgentLaunchPlan> }, held: HeldConversation): Promise<void> {
    for (const pane of [plan.single, ...plan.panes.values()]) {
      if (!pane?.sessionId || !held.ids.includes(pane.sessionId)) continue;
      pane.launch = await held.launch();
      // The launch carries its own configuration folder.
      pane.configDir = null;
      pane.configDirExplicit = null;
    }
  }

  private assertRespawnable(win: Window, server: ServerConfig): void {
    if (!this.startsWorkerAsProgram(server)) return;
    if (win.paneLayout) {
      throw new HostProfileError('unsupported_os', 'Respawning a window with a saved pane layout is not available on Windows hosts yet.');
    }
    if (!win.workerType && win.workingDirectory) {
      throw new HostProfileError('unsupported_os', 'Respawning a plain shell window in its working directory is not available on Windows hosts yet.');
    }
  }

  private assertNotReplaced(run: RunRef): void {
    if (this.taskRepo.isReplaced(run)) throw new RunReplacedError(run.taskId, run.runId);
  }

  private wrapIfSupervised(launch: WorkerLaunch, server: ServerConfig, supervisorTarget: string, supervision: SupervisionContext): string {
    if (!supervision.supervise) return renderLaunchLine(launch, this.dialectOf(server));
    const cmd = renderLaunchLine({ ...launch, env: undefined }, this.dialectOf(server));
    this.supervisorRegistry.clearExitMarker(server.name, supervisorTarget);
    return wrapWithSupervisor(cmd, {
      server,
      dialect: this.dialectOf(server),
      childEnv: launch.env,
      target: supervisorTarget,
      taskId: supervision.taskId ?? undefined,
      unitId: supervision.unitId ?? undefined,
      harnessPrefix: this.harnessPrefix,
      ...this.supervisorRegistry.issueLaunch({
        serverName: server.name,
        target: supervisorTarget,
        taskId: supervision.taskId ?? null,
        unitId: supervision.unitId ?? null,
        windowId: supervision.windowId ?? null,
        runId: supervision.runId,
      }),
    });
  }

  async capturePaneLayout(server: ServerConfig, tmuxTarget: string): Promise<PaneLayout> {
    const ref = muxRefFromTmuxTarget(tmuxTarget);
    const driver = this.resolveDriver(server);
    const captured = await driver.captureLayout(server, ref);
    const panes = captured.panes.map(p => ({
      index: p.index,
      ordinal: p.ordinal,
      command: p.command,
      workingDirectory: p.path,
      title: p.title,
    }));
    return { layout: captured.layout, panes };
  }

  /**
   * The session each worker pane of the window starts with, decided before the window is destroyed: the recorded id (the first pane
   * also takes the window's, or the one found by a scan of the host when none was recorded) and how its conversation is opened —
   * `resume` (it exists), `new` (it never was written) or `attach` (the Claude Code daemon holds it running; #639). The
   * conversation is looked up by its id in the server's conversation logs, not by the directory of the window; one that cannot be
   * looked up is a ConversationCheckError. A claude conversation is first asked of the daemon checker: one the daemon holds has no
   * transcript on disk to probe, so the probe's answer would be wrong — the probe runs only when the check answered `resume` or
   * `unknown`. A check that cannot be asked (`unknown`, an old CLI cannot hold a daemon conversation either) carries its reason in
   * the plan for the caller to log.
   */
  private async planAgentLaunches(
    server: ServerConfig,
    win: Window,
    windowId: number,
  ): Promise<{ single: AgentLaunchPlan | null; panes: Map<number, AgentLaunchPlan> }> {
    const decide = async (workerType: string, recorded: string | null, configDir?: string | null, configDirExplicit?: boolean | null): Promise<AgentLaunchPlan> => {
      const sessionId = recorded ?? (this.sessionCaptureService ? await this.sessionCaptureService.tryScanForWindow(windowId) : null);
      if (!sessionId) return { sessionId: null, conversation: 'resume' };
      const agentType = this.sessionStrategyFactory.create(workerType).conversationLogAgentType;
      if (agentType === null) return { sessionId, conversation: 'resume' };
      // The recorded dir is where the conversation lives, explicit or not (#639 review round 2): for an
      // `claudeConfigDirExplicit === false` window it IS the pane-side default ($HOME/.claude resolved by the session
      // hook), the same place the withoutEnv launch line runs the conversation under — so the daemon checker asked with
      // it queries the registry the conversation actually registers in (never inheriting the hub's own CLAUDE_CONFIG_DIR),
      // and the probe (#542) finds the transcript. A window whose recorded id is not this session's own (a scanned
      // session, another pane) has no dir of its own to ask with. Both lookups take the same value: they answer the
      // same question from the same place.
      // A worker started as a program gets no configuration folder with it, so the conversation is looked for where it will be run.
      const probeConfigDir = (recorded === sessionId && !this.startsWorkerAsProgram(server) ? configDir : null) ?? null;
      const planConfigDir = server.type === 'local' && !this.startsWorkerAsProgram(server) && agentType === 'claude' && recorded === sessionId ? configDir : null;
      const planConfigDirExplicit = planConfigDir ? configDirExplicit : null;
      if (agentType === 'claude' && !this.startsWorkerAsProgram(server)) {
        const verdict: DaemonSessionVerdict = await this.daemonSessionChecker.check(server, sessionId, probeConfigDir);
        if (verdict.status === 'attach') {
          return { sessionId, conversation: 'attach', attachId: verdict.attachId, configDir: planConfigDir, configDirExplicit: planConfigDirExplicit };
        }
        if (verdict.status === 'unknown') {
          return { sessionId, conversation: (await this.conversationProbe.exists(server, agentType, sessionId, probeConfigDir)) ? 'resume' : 'new', configDir: planConfigDir, configDirExplicit: planConfigDirExplicit, daemonCheckUnknownReason: verdict.reason };
        }
      }
      return { sessionId, conversation: (await this.conversationProbe.exists(server, agentType, sessionId, probeConfigDir)) ? 'resume' : 'new', configDir: planConfigDir, configDirExplicit: planConfigDirExplicit };
    };
    if (!win.paneLayout) {
      return { single: win.workerType ? await decide(win.workerType, win.agentSessionId, win.claudeConfigDir, win.claudeConfigDirExplicit) : null, panes: new Map() };
    }
    const panes = new Map<number, AgentLaunchPlan>();
    const firstIndex = win.paneLayout.panes[0]?.index;
    for (const pane of win.paneLayout.panes) {
      const workerType = pane.workerType || (pane.index === firstIndex ? win.workerType : null);
      if (!workerType) continue;
      const recorded = pane.agentSessionId || (pane.index === firstIndex ? win.agentSessionId : null);
      // Only the id the pane recorded is looked for; a scan finds the window's one conversation, which the first pane alone may take.
      panes.set(pane.index, recorded === null && pane.index !== firstIndex ? { sessionId: null, conversation: 'resume' } : await decide(workerType, recorded, pane.agentSessionId ? pane.claudeConfigDir : pane.index === firstIndex ? win.claudeConfigDir : null, pane.agentSessionId ? pane.claudeConfigDirExplicit : pane.index === firstIndex ? win.claudeConfigDirExplicit : null));
    }
    return { single: null, panes };
  }

  /** Says what of a saved pane layout did not come back: in the server's log, and in the task's when the window is one's. */
  private reportLayoutFailures(failures: string[], windowId: number, run: RunRef | null, unitId: number | null): void {
    if (failures.length === 0) return;
    const reason = failures.join('; ');
    console.warn(`[WindowRespawnService] layout_restore_failed (window ${windowId}): ${reason}`);
    if (run && unitId !== null) appendLogAndEmit(this.logRepo, this.events, run, unitId, 'command', { type: 'layout_restore_failed', reason });
  }

  /** The host and owner of a window being respawned; a terminal messaging setting is only added where notices can arrive. */
  private launchTarget(server: Pick<ServerConfig, 'type' | 'hostProfile'>, win: { ownerType: string }): RespawnLaunchTarget {
    return {
      platform: this.transportFactory.hostProfileFor(server)?.platform ?? null,
      serverType: server.type,
      ownerType: win.ownerType,
    };
  }

  private async restorePaneLayout(
    server: ServerConfig,
    ref: MuxRef,
    baseTarget: string,
    paneLayout: PaneLayout,
    win: { ownerType: string; workerType: string | null; agentSessionId: string | null; workerModel: string | null; workingDirectory: string | null; messagingEnabled: boolean },
    supervision: SupervisionContext,
    paneCwds: Map<number, string>,
    // `paneEnv` (Issue #28 review Critical finding): the SAME env the
    // window's first pane was created with (task token + rotated
    // generation, or the legacy uiTokenEnv() for a non-task window) — must
    // be passed to every splitPane() call below, since `split-window -e`
    // is the only thing that keeps an additional pane from silently
    // inheriting the tmux SESSION's own environment instead (see
    // TmuxClient.splitPane's doc comment).
    paneEnv: Record<string, string>,
    // Issue #274: when true, restore layout and working directories but do
    // not launch agent commands — the caller will launch the agent itself.
    skipAgentLaunch = false,
    // Issue #471: when true, include MCP blocking flags in agent commands.
    blockMcp = true,
    panePlans?: Map<number, AgentLaunchPlan>,
  ): Promise<string[]> {
    const driver = this.resolveDriver(server);
    const paneCount = paneLayout.panes.length;
    const firstPaneId = await driver.resolvePane(server, ref, 1);

    // What could not be restored is told and the rest goes on: the window the person had is worth more than all its panes.
    const failures: string[] = [];
    const attempt = async (what: string, run: () => Promise<ExecResult>): Promise<boolean> => {
      const reason = await run().then((result) => (result.code === 0 ? null : result.stderr), (err: unknown) => (err instanceof Error ? err.message : String(err)));
      if (reason !== null) failures.push(`${what}: ${reason}`);
      return reason === null;
    };
    for (let i = 1; i < paneCount; i++) {
      // After one that failed the panes would no longer be the ones their commands are for.
      if (!await attempt(`pane ${i + 1} of ${paneCount}`, async () => (await driver.splitPaneByHandle(server, firstPaneId, i % 2 === 0 ? 'v' : 'h', paneEnv)).result)) break;
      await sleep(200);
    }

    if (paneLayout.layout) await attempt('layout', () => driver.applyLayout(server, ref, paneLayout.layout!));

    const paneIdMap = new Map<number, PaneHandle>();
    const paneEntries = await driver.listPanesByRef(server, ref);
    for (const entry of paneEntries) {
      paneIdMap.set(entry.ordinal, entry.handle);
    }

    const panesToRestore = paneLayout.panes;
    for (const pane of panesToRestore) {
      const paneId = paneIdMap.get(savedPaneOrdinal(paneLayout, pane));
      if (!paneId) continue;
      const cwd = paneCwds.get(pane.index);
      if (cwd) {
        await driver.sendKeysToHandle(server, paneId, [await changeDirectoryLine(() => this.transportFactory.getFileOps(server), this.dialectOf(server), cwd), 'Enter']);
        await sleep(300);
      }

      if (!skipAgentLaunch) {
        const workerType = pane.workerType || (pane.index === paneLayout.panes[0]?.index ? win.workerType : null);
        if (workerType) {
          const strategy = this.sessionStrategyFactory.create(workerType);
          const plan = panePlans?.get(pane.index);
          const launch = plan?.launch ?? strategy.buildRespawnLaunch(plan?.sessionId ?? null, win.workerModel, null, blockMcp, win.messagingEnabled === true, plan?.conversation, plan?.attachId ?? null, this.launchTarget(server, win));
          if (launch) {
            const wrapped = this.wrapIfSupervised(launch, server, baseTarget, supervision);
            const sendCmd = plan?.configDirExplicit === true ? `CLAUDE_CONFIG_DIR="$AZITO_RESUME_CLAUDE_CONFIG_DIR_${pane.index}" ${wrapped}` : plan?.configDirExplicit === false ? this.dialectOf(server).withoutEnv('CLAUDE_CONFIG_DIR', wrapped, await driver.paneCommandByHandle(server, paneId).catch(() => null)) : wrapped;
            await driver.sendKeysToHandle(server, paneId, [sendCmd, 'Enter']);
          }
        }
      }
    }
    return failures;
  }

  private async setupSinglePane(
    server: ServerConfig,
    handle: PaneHandle,
    supervisorTarget: string,
    win: { ownerType: string; workerType: string | null; workerModel: string | null; messagingEnabled: boolean },
    supervision: SupervisionContext,
    singleCwd: string | null,
    blockMcp = true,
    plan: AgentLaunchPlan | null,
  ): Promise<void> {
    const driver = this.resolveDriver(server);
    // A host that starts a worker as a program has no shell to type a directory change into (its cwd was the window's start directory).
    if (singleCwd && !this.startsWorkerAsProgram(server)) {
      await driver.sendKeysToHandle(server, handle, [await changeDirectoryLine(() => this.transportFactory.getFileOps(server), this.dialectOf(server), singleCwd), 'Enter']);
      await sleep(300);
    }

    if (win.workerType) {
      const strategy = this.sessionStrategyFactory.create(win.workerType);
      const launch = plan?.launch ?? strategy.buildRespawnLaunch(plan?.sessionId ?? null, win.workerModel, null, blockMcp, win.messagingEnabled === true, plan?.conversation, plan?.attachId ?? null, this.launchTarget(server, win));
      if (launch) {
        const wrapped = this.wrapIfSupervised(launch, server, supervisorTarget, supervision);
        const sendCmd = plan?.configDirExplicit === true ? `CLAUDE_CONFIG_DIR="$AZITO_RESUME_CLAUDE_CONFIG_DIR" ${wrapped}` : plan?.configDirExplicit === false ? this.dialectOf(server).withoutEnv('CLAUDE_CONFIG_DIR', wrapped, await driver.paneCommandByHandle(server, handle).catch(() => null)) : wrapped;
        await driver.sendKeysToHandle(server, handle, [sendCmd, 'Enter']);
      }
    }
  }
}
