import { generateTaskSlug } from './generateTaskSlug';
import { EventEmitter } from 'events';
import { assertHostFeature, workerStartsAsProgram } from '../../../shared/os/hostFeature';
import { changeDirectoryLine } from '../../../shared/os/changeDirectoryLine';
import { randomBytes } from 'crypto';
import type { ITaskRepository, Task, TaskRunUpdate } from '../Task';
import type { RunRef } from '../../runs/Run';
import { assertLegacyContinuation, assertLegacyStart, assertNotOwnedByBatch, RunEngineUnsupportedError } from '../../runs/runEngine';
import { assertUnitMayWork } from '../../runs/stepsWork';
import { NON_TERMINAL_TASK_STATUSES, type TaskStatus } from '../TaskStatus';
import { failedInRun } from '../../runs/failedInRun';
import type { IUnitRepository, Unit } from '../../units/Unit';
import { usesHttpSignalPath } from '../../units/Unit';
import type { IServerRepository } from '../../servers/Server';
import type { IProjectRepository } from '../../projects/Project';
import type { IProjectServerRepository } from '../../projects/ProjectServer';
import { resolveEffectiveInputPolicy } from '../../projects/ProjectServer';
import type { SqliteProjectSecretRepository } from '../../projects/SqliteProjectSecretRepository';
import type { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import type { SidekickSyncService } from '../../sidekicks/SidekickSyncService';
import type { IExecutionLogRepository, LogType } from '../ExecutionLog';
import type { IMuxClient } from '../../tmux/IMuxClient';
import type { MuxDriverRegistry } from '../../tmux/MuxDriverRegistry';
import { confirmOldWindowGone, createRotatedWindow, createRotatedWindowInLock, ensureSessionWithLock, rollbackWindowReference, runExclusiveForTask, ServerSnapshotMismatchError, withServerLock, type ServerIsolationLock } from './WindowRotation';
import type { KeyedMutex } from '../../../shared/keyedMutex';
import type { IWorktreeService, WorktreeInfo } from '../../git/IWorktreeService';
import type { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import { assertDirectoryContained } from '../../git/PathContainment';
import { type GitIdentity } from '../../git/ensureGitIdentity';
import type { GitProviderService } from '../../git/providers/GitProviderService';
import type { ProjectRepositoryWithToken as ProjectRepository, ProjectRepository as ProjectRepositoryEntry } from '../../projects/Project';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { ServerConfig } from '../../servers/Server';
import { resolveCanonicalRepositoryIdentity } from '../../git/resolveCanonicalRepositoryIdentity';
import type { PaneClassifier } from '../../llm/PaneClassifier';
import type { IContentExtractor } from '../../llm/ContentExtractor';
import type { IWindowRepository } from '../../windows/Window';
import type { IPaneStreamFactory } from '../../tmux/PaneStream';
import { taskResourceName } from '../../../shared/resourceNames';
import type { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import type { ISessionStrategyFactory } from '../../agents/SessionStrategy';
import { buildWorkerLaunchCommand } from '../../agents/LaunchCommand';
import { launchArgv, renderLaunchLine } from '../../agents/WorkerLaunch';
import { programFor } from '../../agents/workerProgram';
import type { PaneProgram } from '../../tmux/IMuxClient';
import { resolveEnvelopeHost } from './AzitoctlPath';
import type { LocalAgentHomes } from '../../agents/agentHomes';
import { createTaskWorktree, unitWorktreeRules, TaskWorktreeError, type TaskWorktreeDeps } from './TaskWorktreeSetup';
import { planNewWorkerLaunch, planResumeWorkerLaunch, planResumeWorkerLaunchDaemonAware, type ResumeWorkerLaunchPlan } from './WorkerLaunchPlan';
import type { DaemonSessionChecker } from '../../agents/claude/DaemonSessionChecker';
import type { ThreadGate } from '../../threads/ThreadGate';
import { shellDialectFor, type ShellDialect } from '../../../shared/os/shellDialect';
import { expandTemplate } from './PromptExpander';
import type { UnitTypeLoader } from '../../sidekicks/UnitTypeLoader';
import { WorkerWaiter } from './WorkerWaiter';
import { WorkerInputService } from './WorkerInputService';
import { PushVerifier } from './PushVerifier';
import { GitInfoCollector, type GitInfo } from './GitInfoCollector';
import { PullRequestCreator } from './PullRequestCreator';
import { PhaseLoopRunner } from './PhaseLoopRunner';
import { appendLogAndEmit } from './AppendLog';
import { OutdatedStartError } from './OutdatedStartError';
import { StartStoppedError } from './StartStoppedError';
import type { UnclosedWindowView } from '@azito/contract';
import { TaskNotFoundError } from './TaskNotFoundError';
import { HttpSignalTurnCoordinator } from './HttpSignalTurnCoordinator';
import type { SupervisorRegistry } from '../../supervisors/SupervisorRegistry';
import { shouldSupervise } from '../../supervisors/SupervisorLaunch';
import { ResourceExhaustedError, type ResourceGuard } from '../../servers/resources/ResourceGuard';
import { checkExecutionGate, ExecutionGateDeniedError, ExecutionGatePendingApprovalError, reverifyExecutionGateInLock, type GateRequest } from './ExecutionGate';
import { assertLaunchValuesHold, LaunchValuesGoneError, launchProjectServers, type LaunchValues } from './LaunchValues';
import { resolveExecutionManifest, hashExecutionManifest } from './ExecutionManifest';
import { buildExecutionSnapshot, freezeSidekicks } from './ExecutionSnapshot';
import { RunReplacedError } from '../../../shared/runReplaced';
import { TuiWorkerRuntime, TuiNotReadyError, workerNotReadyReason, workerPromptSubmissionOf } from './runtime/TuiWorkerRuntime';
import { PromptFileDelivery } from './PromptFileDelivery';
import { tuiAgentKindOfWorkerType } from './runtime/workerScreen';
import { prepareClaudeLaunch } from '../../agents/claude/prepareClaudeLaunch';
import { WorkerRuntimeRegistry } from './runtime/WorkerRuntimeRegistry';
import { labelRegisteredWindow, labelAddedWindowOrRemove } from '../../tmux/labelRegisteredWindow';
import { resolveTaskServerName, resolveMuxWorkspace, resolveUnitId, resolveBaseBranch, resolveAndDetectBaseBranch, canonicalizeBaseBranch } from './TaskExecutionEnv';
import { type MuxDriverKind, type MuxRef, type PaneHandle } from '@azito/shared';
import { muxWindowTarget } from '../../tmux/muxWindowTarget';
import { isSameWindow, taskWindowRef, windowKindOf, windowRefOf } from '../../tmux/windowIdentity';
import { resolveStoredWindowKind } from '../../tmux/storedWindowKind';
import { performDistribution, resolveExecutionRepositoryEntry, resolveRecordedDistributionRepositoryEntry, isDistributionRequired, isDistributionRequiredForContinuation, isDistributionRequiredButRepositoryUnresolved, shouldClearRecordedDistributionRepository, type DistributionOutcome } from './DistributionHelper';
import type { IDistributionStateRepository } from '../../git/hub-transfer/types';
import type { TaskPaneEnvironmentService } from './TaskPaneEnvironmentService';
import type { SqliteAgentTurnRepository } from '../turns/SqliteAgentTurnRepository';
import type { TurnSignalHub } from '../turns/TurnSignalHub';
import type { AgentTurn } from '../turns/AgentTurn';
import type { IPrimaryWindowWaker } from './IPrimaryWindowWaker';
import { isPrimaryTaskWindow } from '../../windows/Window';

// ─── Helpers ───

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Types ───

/** The runs one call of `execute()` writes to: the one waiting for the start, then the one it started. */
interface ExecutionAttempt {
  pending: RunRef | null;
  started: RunRef | null;
  /** What the call has made on the host so far, to be taken back when it is stopped while starting. */
  window: { server: ServerConfig; muxWorkspace: string; windowName: string; tokenId: number } | null;
  /** Only a worktree the task had none of before this call. */
  worktree: { server: ServerConfig; workingDir: string; path: string } | null;
}

/** How long a deletion waits for the loop of a stopped run to end. */
const LOOP_END_WAIT_MS = 10_000;

/** An execution that has not reached its worker yet: what stops one sees it from the moment it begins. */
interface StartingExecution {
  unitId: number;
  abortController: AbortController;
  settled: Promise<void>;
}

interface RunningExecution {
  /** Which run this is: a previous run that ends late must not take the current one off the list. */
  runId: number;
  taskId: number;
  handle: PaneHandle;
  muxRef: MuxRef;
  serverName: string;
  abortController: AbortController;
  /** Resolves when the loop of the run has ended. */
  ended: Promise<void>;
}

/** What a start saw when it was asked for, and what it does once its thread lock is held. */
export interface StartCallbacks {
  expected?: StartExpectation;
  /** Runs under the thread lock after the expected state and the gate passed, before the task is marked in progress. */
  transition?: (task: Task, run: RunRef) => void;
  /** Runs under the thread lock once the task has moved to its running status (before the worker is set up). */
  onStarted?: (task: Task, run: RunRef) => void;
}

export interface StartExpectation {
  run: RunRef;
  statuses: TaskStatus[];
  /** The questions the caller saw; changed ones mean the answer belongs to another question. */
  pendingQuestions?: string | null;
  /** The plan the caller saw; a changed one means the decision was made for another plan. */
  planMarkdown?: string | null;
}

export interface FollowUpOptions extends StartCallbacks {
  phaseNames?: string[];
  answersQuestion?: boolean;
  /** The answer's text is already in this run's log (a held answer dispatched again after its approval). */
  answerRecorded?: boolean;
}

/** An answer on its way to the worker: until it is certainly with the worker, a failure puts the waiting question back. */
interface AnswerAttempt {
  run: RunRef | null;
  priorStatus: TaskStatus | null;
  pendingQuestions: string | null;
  logged: boolean;
  /** How many answers had been submitted when this call was made: another one since means this answer is stale. */
  answersMark: number;
  /** The follow-up has passed its transition and the task is in_progress under it. */
  started: boolean;
  delivered: boolean;
  restored: boolean;
}

// ─── Use Case ───
//
// "Operation" (see modules/operations/routes.ts) means one execution run of
// a Unit against a task; runningExecutions (keyed by unitId) is that run
// registry, exposed read-only via getRunning() / GET /api/operations.

export class ExecuteTaskUseCase {
  private runningExecutions = new Map<number, RunningExecution[]>();
  private startingExecutions = new Map<number, StartingExecution>();
  /** The window of a stopped start that was not seen to close: its worker may still be at work. */
  private unclosedWindows = new Map<number, { server: ServerConfig; ref: MuxRef }>();

  private hasRunningExecution(taskId: number): boolean {
    return [...this.runningExecutions.values()].flat().some((execution) => execution.taskId === taskId);
  }

  private assertExpectedStart(expected: StartExpectation, task: Task | null): Task {
    if (!task) throw new TaskNotFoundError();
    if (this.taskRepo.isReplaced(expected.run)) {
      throw new OutdatedStartError(expected.run.taskId, `run ${expected.run.runId} was replaced`);
    }
    if (!expected.statuses.includes(task.status)) {
      throw new OutdatedStartError(expected.run.taskId, `status is '${task.status}'`);
    }
    if (expected.pendingQuestions !== undefined && expected.pendingQuestions !== task.pendingQuestions) {
      throw new OutdatedStartError(expected.run.taskId, 'the questions changed');
    }
    if (expected.planMarkdown !== undefined && expected.planMarkdown !== task.planMarkdown) {
      throw new OutdatedStartError(expected.run.taskId, 'the plan changed');
    }
    return task;
  }

  /**
   * An answer that failed before it reached the worker left the question unanswered:
   * put it and waiting_input back so the same answer can be sent again. Returns the run it restored.
   * When the in-lock gate stopped it again, the pending approval stays; its prior status is the waiting
   * input and it carries no phase list, so approving it again still counts as the answer.
   */
  private restoreUnsentAnswer(attempt: AnswerAttempt | null, unitId: number, err: unknown): RunRef | null {
    if (!attempt?.run || attempt.delivered || attempt.restored) return null;
    const run = attempt.run;
    if (
      err instanceof OutdatedStartError ||
      err instanceof RunReplacedError ||
      err instanceof TaskNotFoundError
    ) return null;
    if (this.taskRepo.isReplaced(run)) return null;
    attempt.restored = true;
    const currentStatus = this.taskRepo.findByRun(run)?.status;
    const message = err instanceof Error ? err.message : String(err);
    const logOnly = (): RunRef => {
      this.appendLog(run, unitId, 'status_change', { status: 'error', operation: 'answer_not_sent', message });
      return run;
    };
    if (err instanceof ExecutionGatePendingApprovalError) {
      if (currentStatus !== 'pending_approval') return logOnly();
      this.taskRepo.updateRun(run, {
        pendingQuestions: attempt.pendingQuestions,
        pendingOperationPriorStatus: 'waiting_input',
        pendingFollowUpPhases: null,
      });
      return run;
    }
    // An archived (or otherwise moved on) run keeps its status. `failed` is this attempt's own: a refusal inside it writes that first.
    const stillOurs = currentStatus === 'failed' || currentStatus === (attempt.started ? 'in_progress' : attempt.priorStatus);
    if (!stillOurs) return logOnly();
    const restoreStatus: TaskStatus = attempt.priorStatus === 'review' && attempt.pendingQuestions === null ? 'review' : 'waiting_input';
    this.taskRepo.updateRun(run, { pendingQuestions: attempt.pendingQuestions });
    this.taskRepo.updateStatus(run, restoreStatus);
    this.appendLog(run, unitId, 'status_change', { status: restoreStatus, operation: 'answer_not_sent', message });
    return run;
  }

  /** A follow-up that no longer owns the task (archived, or moved on by another action) must not write its status back. */
  private wasTakenAway(run: RunRef): boolean {
    const status = this.taskRepo.findByRun(run)?.status;
    return status === 'archived' || status === 'open';
  }

  private readonly gitInfoCollector: GitInfoCollector;
  private readonly pushVerifier: PushVerifier;
  private readonly pullRequestCreator: PullRequestCreator;
  private readonly workerInput: WorkerInputService;
  private readonly workerWaiter: WorkerWaiter;
  private readonly phaseLoopRunner: PhaseLoopRunner;
  private readonly httpSignalCoordinator: HttpSignalTurnCoordinator;
  private readonly runtimeRegistry: WorkerRuntimeRegistry;

  constructor(
    private taskRepo: ITaskRepository,
    private unitRepo: IUnitRepository,
    private serverRepo: IServerRepository,
    private projectRepo: IProjectRepository,
    private projectServerRepo: IProjectServerRepository,
    private sidekickLoader: SidekickPackageLoader,
    private logRepo: IExecutionLogRepository,
    private worktreeServiceFactory: WorktreeServiceFactory,
    private gitProvider: GitProviderService,
    private transportFactory: TransportFactory,
    private paneClassifier: PaneClassifier,
    private contentExtractor: IContentExtractor,
    private paneStreamFactory: IPaneStreamFactory,
    private windowRepo: IWindowRepository,
    private sessionStrategyFactory: ISessionStrategyFactory,
    private sidekickSyncService: SidekickSyncService,
    private turnRepo: SqliteAgentTurnRepository,
    private turnSignalHub: TurnSignalHub,
    private supervisorRegistry: SupervisorRegistry,
    private unitTypeLoader: UnitTypeLoader,
    private resourceGuard: ResourceGuard,
    private projectSecretRepo: SqliteProjectSecretRepository,
    // Shared task-events EventEmitter (Issue #328 fifteenth-round review) —
    // injected, not self-created, so TaskRestoreService and
    // WindowRespawnService can emit on the SAME instance buildServer.ts's
    // NotificationBus/push bridges subscribe to via
    // `executeTaskUseCase.events.on('log', ...)`. Before this, this class
    // created its own private EventEmitter that only ITS OWN appendLog()
    // calls (and PhaseLoopRunner's, injected from this class) ever emitted
    // on — TaskRestoreService.restore() and WindowRespawnService's
    // execution-gate enforcement wrote execution_log rows directly and had
    // no way to reach it, so a pending_approval block from either path was
    // silently unnotified. See AppendLog.ts's appendLogAndEmit() doc
    // comment for the shared helper this and those two classes now all use.
    public readonly events: EventEmitter,
    // Issue #28 Phase A後半: the sole task-pane env builder — see
    // TaskPaneEnvironmentService's own doc comment. Replaces this class's
    // former private buildExtraEnv() (removed), which only ever assembled
    // secrets + agent-server env and left AZITO_TASK_TOKEN unissued.
    private paneEnvService: TaskPaneEnvironmentService,
    // Issue #29 review (7th pass), Important finding 1: the SAME
    // per-server-name mutex `modules/servers/routes.ts`'s PUT handler and
    // `modules/tmux/routes/sessions.ts`'s manual window/pane routes already
    // serialize the isolation false->true transition against (see that
    // mutex's own doc comment) — required, not optional, so this class can
    // never construct a window without it. Passed straight through to
    // `WindowRotation.createRotatedWindow`/`createSecondaryWindow` bundled
    // with `serverRepo` as a `ServerIsolationLock` (see its own doc comment
    // in WindowRotation.ts for why env-resolution must be locked+refetched
    // through this exact key).
    private serverIsolationMutex: KeyedMutex,
    // Issue #29 Step 3a: threaded through to enforceExecutionGate() below and
    // to the PhaseLoopRunner instance this class constructs (its own
    // per-phase re-verification needs the identical flag) — resolved ONCE at
    // the composition root (app/wiring.ts, shared/auth/scopedAuthFlag.ts) and
    // passed down, never re-read from process.env here (Resolve at the
    // Boundary). Required (not optional) so a caller can never forget to
    // wire it and silently fall back to treating scoped auth as enabled.
    private scopedAuthEnabled: boolean,
    private sleepTaskWindows: (taskId: number) => Promise<number[]>,
    private pushNotaryService: import('../../git/hub-transfer/PushNotaryService').PushNotaryService | null = null,
    private fetchDistributionService: import('../../git/hub-transfer/FetchDistributionService').FetchDistributionService | null = null,
    // Issue #87 review (forge/87-mirror follow-up), Important finding 3: the
    // SAME instance `fetchDistributionService` itself writes to on every
    // successful distribution (see wiring.ts's `buildFetchDistributionService`)
    // — used by `shouldClearRecordedDistributionRepository` to decide whether
    // a not-required-this-run execute() may clear `task.distributionRepositoryId`.
    // Nullable only because some test fixtures don't wire it; when null,
    // there is no way to corroborate whether the current server still holds
    // the recorded repository's content, so — per this fix's "insufficient
    // information must fail toward keeping the record" rule — the record is
    // left untouched rather than cleared. See the field's use below.
    private distributionStateRepo: IDistributionStateRepository | null = null,
    private muxDriverRegistry: MuxDriverRegistry,
    // Issue #274: wakes sleeping primary windows and detects running sessions
    // for follow-up's window resolution, without pulling WindowRespawnService
    // as a direct dependency (avoids circular dependency direction: tasks →
    // windows is forbidden). Wired as an adapter in wiring.ts.
    private primaryWindowWaker: IPrimaryWindowWaker,
    private taskTempFiles: TaskTempFiles,
    private harnessPrefix: string,
    private hubGitIdentity: GitIdentity | null,
    private localHomes: LocalAgentHomes,
    // Issue #639: asked before a follow-up restarts a Claude worker whether the daemon holds the conversation (an
    // attach launch then, instead of a --resume the CLI would refuse). Same singleton the respawn path uses.
    private daemonSessionChecker: DaemonSessionChecker,
    // Serializes every start of a thread with archiving it; one instance for the whole hub.
    private threadGate: ThreadGate,
    /** No worktree of a task is made from a folder that is being removed. */
    private folders: TaskWorktreeDeps['folders'],
  ) {
    this.gitInfoCollector = new GitInfoCollector(this.transportFactory);
    this.pushVerifier = new PushVerifier(this.transportFactory, this.gitProvider);
    this.pullRequestCreator = new PullRequestCreator(
      this.taskRepo,
      this.gitProvider,
      (run, unitId, type, content) => this.appendLog(run, unitId, type, content),
    );
    this.workerInput = new WorkerInputService(
      this.muxDriverRegistry,
      this.supervisorRegistry,
      (run, unitId, type, content) => this.appendLog(run, unitId, type, content),
    );
    this.workerWaiter = new WorkerWaiter(
      this.muxDriverRegistry,
      this.transportFactory,
      this.paneClassifier,
      this.contentExtractor,
      this.paneStreamFactory,
      (run, unitId, type, content) => this.appendLog(run, unitId, type, content),
      (run) => this.taskRepo.touch(run),
      this.workerInput,
    );
    this.httpSignalCoordinator = new HttpSignalTurnCoordinator(this.turnRepo, this.turnSignalHub);
    const promptFiles = new PromptFileDelivery(this.transportFactory, this.taskTempFiles, (run, unitId, type, content) => this.appendLog(run, unitId, type, content));
    const tuiRuntime = new TuiWorkerRuntime(this.workerInput, this.workerWaiter, this.httpSignalCoordinator, this.supervisorRegistry, this.harnessPrefix, promptFiles);
    this.runtimeRegistry = new WorkerRuntimeRegistry();
    this.runtimeRegistry.register('tui', tuiRuntime);
    this.phaseLoopRunner = new PhaseLoopRunner(
      this.taskRepo,
      this.projectRepo,
      this.projectServerRepo,
      this.unitRepo,
      this.sidekickLoader,
      this.workerWaiter,
      this.pushVerifier,
      this.gitInfoCollector,
      this.gitProvider,
      this.pullRequestCreator,
      (server) => this.getWorktreeService(server),
      (run, unitId, type, content) => this.appendLog(run, unitId, type, content),
      this.transportFactory,
      this.sidekickSyncService,
      this.httpSignalCoordinator,
      this.workerInput,
      this.unitTypeLoader,
      this.runtimeRegistry,
      this.serverRepo,
      this.projectSecretRepo,
      this.scopedAuthEnabled,
      this.pushNotaryService,
      this.sleepTaskWindows,
      this.taskTempFiles,
      this.harnessPrefix,
    );
  }

  setActivitySource(source: { isKeyWorking(serverName: string, target: string): boolean }): void {
    this.phaseLoopRunner.setActivitySource(source);
  }

  // Bundled once per call (cheap object literal — `serverRepo`/`serverIsolationMutex`
  // themselves are the singletons) so createRotatedWindow/createSecondaryWindow
  // call sites below don't each re-spell the same two-field object. See
  // ServerIsolationLock's doc comment in WindowRotation.ts.
  private get serverIsolationLock(): ServerIsolationLock {
    return { serverIsolationMutex: this.serverIsolationMutex, serverRepo: this.serverRepo };
  }

  private resolveDriver(server: ServerConfig): IMuxClient {
    return this.muxDriverRegistry.resolve(server);
  }

  /** The shell of the server's panes: what a line typed into one (cd, launch, supervisor wrap) is written in. */
  private dialectOf(server: ServerConfig): ShellDialect {
    return shellDialectFor(this.transportFactory.hostProfileFor(server));
  }

  /** What the worktree step uses of this use case (it is shared with the follow-up and restore paths, which are not methods of it). */
  private get worktreeDeps(): TaskWorktreeDeps {
    return {
      folders: this.folders,
      taskRepo: this.taskRepo,
      contentExtractor: this.contentExtractor,
      transportFactory: this.transportFactory,
      worktreeServiceFactory: this.worktreeServiceFactory,
      hubGitIdentity: this.hubGitIdentity,
      localHomes: this.localHomes,
      // A task's own run is always a Unit's.
      appendLog: (run, unitId, type, content) => this.appendLog(run, unitId!, type, content),
    };
  }

  private getWorktreeService(server: ServerConfig): IWorktreeService {
    const transport = this.transportFactory.getTransport(server);
    return this.worktreeServiceFactory.create(transport);
  }

  /**
   * Thin wrapper over the shared `assertDirectoryContained` (modules/git/
   * PathContainment.ts) that resolves this class's transport for `server`.
   * The actual resolve+verify logic now lives in the shared function so
   * `TaskRestoreService` and `WindowRespawnService` can run the same check
   * without going through this use case (Issue #27 review finding 1) —
   * this method only exists to avoid repeating `getPathResolver`-style
   * transport wiring at each call site below. Returns the resolved
   * (symlink-free) path; callers must use that return value, not
   * `candidateDir`, for whatever follows (Issue #27 review finding 2).
   * Callers guard `candidateDir` truthiness themselves since failure
   * handling (log/fail-task/cleanup) differs by call site.
   */
  private async assertDirectoryContained(
    server: ServerConfig,
    { target, allowedRoot }: { target: string; allowedRoot: string | null | undefined },
    label: string,
  ): Promise<string> {
    // No configured boundary: nothing to resolve, so the host's file operations are not even asked for.
    if (!allowedRoot) return target;
    return assertDirectoryContained(this.transportFactory.getFileOps(server), { target, allowedRoot }, label);
  }

  /**
   * Runs the untrusted-input execution gate (Issue #328) and, when it
   * blocks, marks the task accordingly and throws before any worker,
   * worktree, or secret touches it. Called at the top of every entry point
   * here that can launch or resume a worker (execute/followUp/
   * resumeStateMachine); TaskRestoreService.restore and
   * WindowRespawnService.enforceExecutionGate run the same
   * checkExecutionGate()+resolveExecutionManifest() pairing independently
   * since they resolve their own task/server and have no dependency on this
   * use case. Returns the project/projectServer it resolved so callers that
   * need them anyway (execute()'s working-directory logic) don't re-fetch.
   *
   * `operation` records WHICH blocked entry point this was, in
   * task.pendingOperation, so the approval handler
   * (modules/tasks/execution/ExecutionApprovalDecision.ts's approve-execution) can resume the exact
   * operation a human approved instead of re-inferring it from
   * task.tmuxWindow (Issue #328 third-round review finding 1: that
   * heuristic couldn't tell "never started" apart from "was being
   * restored from archive", since TaskRestoreService.restore also blocks
   * before tmuxWindow is ever set — see ExecutionManifest.ts's module doc
   * comment for the related field-coverage discussion).
   * `execute()` passes 'execute' (fresh start, no window yet); followUp()/
   * resumeStateMachine() both pass 'resume' (continuing a run whose window
   * already exists) — both resume via resumeStateMachine() on approval,
   * matching the pre-existing behavior for those two entry points.
   */
  /**
   * Public (not private) because /api/tasks/:id/answer and
   * /api/units/:id/approve-plan (modules/tasks/routes.ts,
   * modules/units/routes.ts) need to run this exact check synchronously,
   * BEFORE consuming task.pendingQuestions/the submitted answers or feedback,
   * instead of discovering the block only after followUp() has already been
   * kicked off fire-and-forget (Issue #328 sixth-round review finding 1: that
   * ordering lost both the question record and the human's answer text on a
   * block). Reusing this method rather than a second gate-check
   * implementation keeps "what blocks execution" defined in exactly one
   * place.
   *
   * `operation` records WHICH blocked entry point this was — see the
   * per-operation transition table on Task.pendingOperation for the
   * authoritative list and what the approval handler does for each.
   * 'resume_await_answer'/'resume_await_plan_review' exist because those two
   * callers check the gate BEFORE persisting the human's answers/feedback:
   * unlike plain 'resume' (auto-resumed via resumeStateMachine() on
   * approval), these must NOT be auto-resumed, since nothing was persisted
   * for resumeStateMachine() to pick up — the approval handler instead
   * restores task.status to pendingOperationPriorStatus and leaves it for the
   * human to resubmit the same request (Issue #328 seventh-round review
   * symptom A).
   *
   * No `server: ServerConfig` parameter (Issue #328 tenth-round review
   * finding 1: this method used to take one and never read it — dead
   * wiring that masked the actual gap, which was that the MANIFEST itself
   * never resolved a ServerConfig at all, see ExecutionManifest.ts's
   * `server` field doc comment). resolveExecutionManifest() below now
   * resolves the target server itself, via the exact same `serverName`
   * every caller here already resolved before calling in — passing a
   * second, separately-captured copy through this parameter would be the
   * same divergent-resolution-path risk this file's callers already avoid
   * for Unit/projectServer.
   */
  enforceExecutionGate(
    task: Task,
    unitId: number,
    request: GateRequest,
    baseBranchOverride?: string | null,
    followUpBody?: string,
    followUpPhases?: string[],
  ) {
    const { operation } = request;
    // What is refused or warned about is written on the run the operation is for; for an execution, on the run its caller
    // picked for a refusal before a start.
    const gateRun = (): RunRef => (request.operation === 'execute' ? request.run() : request.run);
    // resolveExecutionManifest() re-resolves the same (task.unitId ??
    // project.defaultUnitId) / serverName the caller already resolved via
    // resolveExecutionEnv() — it's what turns the fingerprint into a
    // fingerprint of RESOLVED execution content instead of raw task columns
    // (see ExecutionManifest.ts). `project`/`projectServer` returned here are
    // reused by execute()'s working-directory logic below, same as before.
    //
    // operationKind: only `operation === 'execute'` is a FRESH run that has
    // not distributed anything yet this time — `performDistribution` is
    // about to read the CURRENT `projectServer.distributionRepositoryId`
    // regardless of what a past run recorded, so the gate must hash that
    // same current value ('execute'). Every other `operation` value here
    // ('resume'/'resume_await_answer'/'resume_await_plan_review') is
    // resuming a run whose working directory a past execute() already
    // populated — the recorded repository is authoritative for those
    // ('continuation'). See resolveExecutionManifest's own doc comment for
    // the full rationale (Issue #87 review, forge/87-mirror follow-up,
    // Important finding).
    const { manifest, project, projectServer, serverConfig } = resolveExecutionManifest(task, {
      unitRepo: this.unitRepo,
      projectRepo: this.projectRepo,
      projectServerRepo: this.projectServerRepo,
      serverRepo: this.serverRepo,
      projectSecretRepo: this.projectSecretRepo,
      unitTypeLoader: this.unitTypeLoader,
      sidekickLoader: this.sidekickLoader,
    }, operation === 'execute' ? 'execute' : 'continuation', undefined, undefined, baseBranchOverride);
    const manifestHash = hashExecutionManifest(manifest);
    // Issue #29 Step 3a: the 3-point AND gate for 'allow' is re-evaluated on
    // every entry point, not just resolved once at approval time — see
    // resolveEffectiveInputPolicy's own doc comment for why (isolation
    // verification is a live, time-bounded fact, not something a human
    // approval should freeze).
    const effective = resolveEffectiveInputPolicy(projectServer, serverConfig, this.scopedAuthEnabled);
    if (effective.allowDegradedReason) {
      this.appendLog(gateRun(), unitId, 'command', {
        type: 'execution_policy_degraded',
        requestedPolicy: effective.requestedPolicy,
        effectivePolicy: effective.effectivePolicy,
        allowDegradedReason: effective.allowDegradedReason,
      });
    }
    const gate = checkExecutionGate(task, effective.effectivePolicy, manifestHash);
    if (gate.allowed) return { project, projectServer };

    this.appendLog(gateRun(), unitId, 'command', { type: 'execution_gate_blocked', reason: gate.reason });
    if (gate.reason === 'pending_approval') {
      // Atomic compare-and-swap (Issue #328 review round): a second blocked
      // entry point (e.g. a follow-up racing an execute() for the same
      // untrusted task) must NOT overwrite an already-recorded
      // pendingOperation/pendingOperationPriorStatus — see
      // recordExecutionGateBlock's doc comment on ITaskRepository for why
      // the old unconditional `taskRepo.update(...)` here could both lose
      // the first block's operation identity AND corrupt
      // pendingOperationPriorStatus with 'pending_approval' itself.
      // manifestHash is passed through so the guarded UPDATE can also detect
      // a concurrent approval that already matches this exact manifest
      // (Issue #328 review round fix 2).
      // An execution's block waits on the run that will carry it out, made now; any other stays on the run going on.
      const run = request.operation === 'execute' ? this.taskRepo.prepareRun(task.id) : request.run;
      const recorded = this.taskRepo.recordExecutionGateBlock(run, {
        pendingOperation: operation,
        priorStatus: task.status,
        manifestHash,
        pendingFollowUpBody: followUpBody,
        pendingFollowUpPhases: followUpPhases ? JSON.stringify(followUpPhases) : undefined,
      });
      if (recorded) {
        // Separate 'status_change' log entry (Issue #51), not just the
        // 'command' entry above — buildServer.ts's NotificationBus bridge
        // (`executeTaskUseCase.events.on('log', ...)`) only turns a
        // 'status_change' entry into a `task:status` WS event, the same
        // mechanism that already surfaces 'waiting_for_human'/'phase_review'
        // as browser notifications. Without this, a task blocked here would
        // sit at pending_approval with no notification ever reaching the UI.
        this.appendLog(gateRun(), unitId, 'status_change', { status: 'pending_approval', operation });
      } else {
        // Another operation is already recorded as the pending block — the
        // first block's own 'status_change' already notified the client;
        // logging a second one here would misreport `operation` as the one
        // that will actually resume on approval.
        this.appendLog(gateRun(), unitId, 'command', { type: 'execution_gate_already_pending', operation });
      }
      throw new ExecutionGatePendingApprovalError(task.id);
    }
    // 'denied': leave task status untouched — same rationale as the resource
    // guard's pre-launch block above (task hasn't started, nothing to roll
    // back) but unlike that block this isn't transient; a human must change
    // the project server's input_policy before a retry can succeed.
    throw new ExecutionGateDeniedError(task.id);
  }

  /**
   * In-lock counterpart of {@link enforceExecutionGate} (Issue #29 Step 3a
   * review, Important finding 2): re-resolves the manifest from `currentTask`
   * (the row re-read inside `runExclusiveForTask`, not the possibly-stale
   * `task` `enforceExecutionGate` ran against before either lock was queued
   * for) and re-runs `resolveEffectiveInputPolicy()`/`checkExecutionGate()`
   * against `freshServer` — the row `withServerLock` already re-read once
   * the per-server isolation lock was actually acquired. Passed as
   * `createRotatedWindow`/`createRotatedWindowInLock`'s `preCheck` so it
   * runs immediately before any task-token/secret env is built, not after.
   * See `ExecutionGate.reverifyExecutionGateInLock`'s own doc comment for
   * the TOCTOU this closes.
   *
   * Returns the `project`/`projectServer` snapshot this in-lock resolution
   * actually gated against (Issue #87 16th-round review, Important finding
   * 2): the caller's own `projectServer`/`project` were resolved by
   * `enforceExecutionGate` BEFORE the resource guard, workingDir
   * containment, and window creation — none of which hold any lock — so a
   * `distribute_code` toggle landing in that window would leave
   * `performDistribution` (called after this preCheck returns) deciding
   * against a snapshot older than the one the gate itself just re-verified
   * with. Returning it here lets the caller re-point `performDistribution`
   * and the base-branch resolution feeding it at the SAME snapshot the gate
   * passed, without re-querying a third time.
   */
  private reverifyGateInLock(
    currentTask: Task,
    unitId: number,
    request: GateRequest,
    freshServer: ServerConfig,
    baseBranchOverride?: string | null,
    followUpBody?: string | null,
    followUpPhases?: string | null,
    /** What the launch uses, when the check is of what is about to be launched instead of what is stored now. */
    launching?: LaunchValues,
  ): {
    project: ReturnType<typeof resolveExecutionManifest>['project'];
    projectServer: ReturnType<typeof resolveExecutionManifest>['projectServer'];
    manifest: ReturnType<typeof resolveExecutionManifest>['manifest'];
  } {
    // Same 'execute' vs 'continuation' mapping as enforceExecutionGate()
    // above — only a FRESH execute() (never distributed anything this run)
    // may hash the CURRENT project-server repository config; every other
    // `operation` value re-verifies a run that is already resuming/
    // continuing past distribution.
    const { manifest, project, projectServer } = resolveExecutionManifest(currentTask, {
      unitRepo: launching ? { findById: () => launching.unit } as unknown as IUnitRepository : this.unitRepo,
      projectRepo: this.projectRepo,
      projectServerRepo: launching ? launchProjectServers(this.projectServerRepo, launching) : this.projectServerRepo,
      serverRepo: this.serverRepo,
      projectSecretRepo: this.projectSecretRepo,
      unitTypeLoader: this.unitTypeLoader,
      sidekickLoader: launching?.sidekicks ?? this.sidekickLoader,
    }, request.operation === 'execute' ? 'execute' : 'continuation', undefined, launching?.serverName, baseBranchOverride);
    const manifestHash = hashExecutionManifest(manifest);
    reverifyExecutionGateInLock(
      { taskRepo: this.taskRepo, logRepo: this.logRepo, events: this.events },
      currentTask,
      unitId,
      request,
      projectServer,
      freshServer,
      this.scopedAuthEnabled,
      manifestHash,
      null,
      followUpBody,
      followUpPhases,
    );
    return { project, projectServer, manifest };
  }

  private appendLog(run: RunRef, unitId: number, type: LogType, content: unknown): void {
    appendLogAndEmit(this.logRepo, this.events, run, unitId, type, content);
  }

  /**
   * Shared cleanup for a failure that happens AFTER the task window was
   * already created and the task marked `in_progress` (execute()'s
   * post-window-creation span: fetch distribution, worktree creation,
   * worktree path containment) — review finding (Issue #87 third-party
   * review, Important 1): the fetch-distribution failure branch used to only
   * `throw`, leaving the task `in_progress` with a live, still-authenticated
   * window and an un-revoked token. This factors out exactly the rollback
   * the pre-existing worktree-failure branches already performed (marks the
   * task `failed`, then kills the window and revokes ITS OWN generation's
   * token via {@link rollbackWindowReference}) so a THIRD failure branch
   * doesn't reimplement it a third time.
   *
   * `extraTaskUpdate` lets a caller merge in `worktreePath`/`worktreeBranch`
   * (e.g. `null, null` for the path-rejected branch) into the SAME
   * generation-guarded `updateStatusIfWindowMatches` UPDATE as the status
   * write — not a separate, unconditional `taskRepo.update()` call. Issue
   * #87 third-party review, seventh pass, Important finding 2: a second
   * unconditional `update()` after the guarded status write clobbered
   * `worktreePath`/`worktreeBranch` even when the guard had just refused the
   * status write because a NEWER generation had already persisted its own
   * worktree for this same task — the stale rollback erased a live
   * execution's worktree info. Routing both through one guarded statement
   * means the guard not matching now blocks BOTH fields, not just status.
   *
   * Scoped to `tokenId` (the generation `createRotatedWindow` issued for
   * THIS execute() call, inside `runExclusiveForTask`), not the whole task —
   * a blanket revoke here could otherwise clobber a newer generation a
   * concurrent rotation for this task already persisted. `tmuxWindow` is
   * cleared only once the kill is CONFIRMED gone, via
   * `clearTmuxWindowIfMatches(taskId, windowName)` (gated on this call's own
   * `windowName`) — never an unconditional null-out, for the same reason
   * (see the original worktree_failed/worktree_path_rejected comments this
   * replaces for the full Issue #28 third-party review history behind these
   * two properties). Errors from the rollback itself are swallowed (best
   * effort) — same as the two call sites this replaces — since surfacing
   * them here would replace the caller's own actual failure message.
   *
   * Issue #87 third-party review, Important finding 1: this whole span runs
   * OUTSIDE `runExclusiveForTask` (same gap as the window-reference clear
   * above), so a concurrent execute()/followUp() for the SAME task can
   * already have created its OWN newer window generation and moved the task
   * to `in_progress` while THIS call's post-window-creation step is still
   * failing and about to roll back. An unconditional `update(taskId, {
   * status: 'failed' })` would stomp that newer, still-live execution's
   * status. The status write now goes through
   * `updateStatusIfWindowMatches(taskId, windowName, 'failed')` — gated on
   * this call's own `windowName`, exactly like `clearTmuxWindowIfMatches`
   * above — so it becomes a no-op once the row has moved on to a different
   * generation. `extraTaskUpdate` (worktreePath/worktreeBranch on the
   * worktree_path_rejected branch) is passed through to the SAME guarded
   * call (seventh pass, Important finding 2) instead of a second
   * unconditional `taskRepo.update()` — see that method's own doc comment
   * for the clobber this closes.
   */
  /** Saves the primary window row of a window just created for the task, replacing any earlier primary row. */
  private registerCreatedPrimaryWindow(taskId: number, serverName: string, ref: MuxRef, label: string, unit: Pick<Unit, 'workerType' | 'workerModel'>): void {
    for (const w of this.windowRepo.findByTask(taskId)) {
      if (w.ownerType === 'task' && w.isPrimary) this.windowRepo.remove(w.id);
    }
    this.windowRepo.add({
      ownerType: 'task',
      projectId: null,
      taskId,
      serverName,
      tmuxTarget: muxWindowTarget(ref),
      muxRef: ref,
      label,
      isPrimary: true,
      windowType: unit.workerType ? 'agent' : 'terminal',
      workerType: unit.workerType,
      workerModel: unit.workerModel,
      agentSessionId: null,
      launchCommand: null,
      workingDirectory: null,
      paneLayout: null,
      sleeping: false,
    });
  }

  /**
   * The status_change entry of a task stopped because its worker was not at its input (a dialog, a shell, an unknown screen). It is what
   * the push / in-app notification for a failed task follows; without it the task would fail without anyone being told.
   */
  private logWorkerNotReady(run: RunRef, unitId: number, err: unknown): void {
    const reason = workerNotReadyReason(err);
    this.appendLog(run, unitId, 'status_change', { status: 'worker_not_ready', ...(reason ? { reason } : {}), message: (err as Error).message });
  }

  /** Before a Claude worker is started on `server`: the host's Claude Code settings (see {@link prepareClaudeLaunch}); anything else is left alone. */
  private async prepareClaudeLaunchFor(server: ServerConfig, unit: Pick<Unit, 'workerType'>, run: RunRef, unitId: number): Promise<void> {
    if (unit.workerType !== 'claude') return;
    await prepareClaudeLaunch(this.transportFactory.getTransport(server), (entry) => this.appendLog(run, unitId, 'command', entry));
  }

  /**
   * The directory a follow-up's worker runs in: the task's worktree when it still exists, else its working directory. Neither is trusted
   * because it exists on disk: both fields are settable through `PUT /api/tasks/:id`, so a directory outside the project's is refused
   * (the task is failed with a `working_directory_rejected` entry), like a first run's. The checked (symlink-free) path is returned, and
   * null when the task has no directory at all.
   */
  private async resolveFollowUpDirectory(server: ServerConfig, task: Task, serverName: string, unitId: number, run: RunRef): Promise<string | null> {
    const project = this.projectRepo.findById(task.projectId);
    const projectServer = project ? this.projectServerRepo.find(task.projectId, serverName) : null;
    const allowedRoot = projectServer?.workingDirectory || null;
    let dir = task.worktreePath && await this.getWorktreeService(server).exists(task.worktreePath)
      ? task.worktreePath
      : (task.workingDirectory || projectServer?.workingDirectory);
    if (dir && allowedRoot) {
      try {
        dir = await this.assertDirectoryContained(server, { target: dir, allowedRoot }, 'follow-up working directory');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.appendLog(run, unitId, 'command', { type: 'working_directory_rejected', message });
        this.taskRepo.updateStatus(run, 'failed');
        throw new Error(`Follow-up working directory rejected: ${message}`);
      }
    }
    return dir || null;
  }

  /** Removes the worktree a Windows run made before its window, when the window could not be created; clears the task's record of it. */
  private async discardPreparedWorktree(run: RunRef, unitId: number, server: ServerConfig, workingDir: string | null, worktree: WorktreeInfo | null): Promise<void> {
    const { taskId } = run;
    if (!worktree || !workingDir) return;
    try {
      await this.getWorktreeService(server).remove(workingDir, worktree.path);
    } catch (cleanupErr) {
      this.appendLog(run, unitId, 'command', { type: 'worktree_cleanup_failed', message: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr) });
    }
    this.taskRepo.updateRun(run, { worktreePath: null, worktreeBranch: null });
  }

  private async rollbackWindowAfterPostCreationFailure(
    run: RunRef,
    server: ServerConfig,
    muxWorkspace: string,
    windowName: string,
    tokenId: number,
    revokeReason: string,
    extraTaskUpdate?: { worktreePath: string | null; worktreeBranch: string | null },
  ): Promise<boolean> {
    const { taskId } = run;
    // The window name is the task's: once a later run has started, the window under it is that run's. Only this one's token goes.
    if (this.taskRepo.isReplaced(run)) {
      this.paneEnvService.revokeGeneration(tokenId, revokeReason);
      return false;
    }
    if (extraTaskUpdate) {
      this.taskRepo.updateStatusIfWindowMatches(run, windowName, 'failed' as TaskStatus, tokenId, extraTaskUpdate);
    } else {
      this.taskRepo.updateStatusIfWindowMatches(run, windowName, 'failed' as TaskStatus, tokenId);
    }
    try {
      const rollbackDriver = this.resolveDriver(server);
      const { success } = await rollbackWindowReference(
        rollbackDriver.closeWindow(server, { kind: rollbackDriver.kind, workspace: muxWorkspace, window: windowName }),
        this.paneEnvService,
        tokenId,
        revokeReason,
        () => {
          this.taskRepo.clearTmuxWindowIfMatches(run, windowName);
          // The window is gone: so is the primary row `registerCreatedPrimaryWindow` saved for it.
          for (const w of this.windowRepo.findByTask(taskId)) {
            if (w.ownerType === 'task' && w.isPrimary && w.muxRef?.window === windowName) this.windowRepo.remove(w.id);
          }
        },
        () => {},
      );
      return success;
    } catch (err) {
      console.warn(`[ExecuteTask] the window of task ${taskId} was not rolled back: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /**
   * Marks the task `failed` and logs when `err` is a
   * {@link ServerSnapshotMismatchError} (Issue #29 review, 12th pass,
   * Critical finding 1) — the server row `ensureSessionWithLock`/
   * `createRotatedWindow` re-read once the isolation lock was actually held
   * disagreed with the one this run's execution gate / resource / containment
   * checks ran against, so continuing would mean acting on an endpoint or
   * credential set that was never the one approved. Every call site below
   * that wraps `ensureSessionWithLock`/`createRotatedWindow` checks this
   * first, before any generic error-wrapping of its own, so the mismatch
   * error's identity survives for callers/tests that want to distinguish it
   * — returns whether `err` was in fact a mismatch, purely so call sites can
   * decide whether to fall through to their own generic handling.
   */
  private failOnServerSnapshotMismatch(err: unknown, runOf: () => RunRef, unitId: number): boolean {
    if (!(err instanceof ServerSnapshotMismatchError)) return false;
    const run = runOf();
    const { taskId } = run;
    this.appendLog(run, unitId, 'command', { type: 'server_snapshot_mismatch', message: err.message });
    this.taskRepo.updateStatus(run, 'failed');
    return true;
  }

  /**
   * Resolves the PR/MR URL for a branch via GitProviderService. Returns null
   * (not a fallback CLI guess) when the repo has no owner/name or the lookup
   * fails — PR URL is best-effort metadata, never a phase-completion gate.
   */
  private async findPrUrl(repo: ProjectRepository | null | undefined, branch: string | null): Promise<string | null> {
    if (!branch || !repo || !repo.owner || !repo.repoName) return null;
    try {
      const pr = await this.gitProvider.findPullRequestByBranch(repo, branch);
      return pr?.htmlUrl ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Resolves "where" (serverName/muxWorkspace) and "what" (Unit — behavior +
   * runtime) a task runs with. Fail-fast: when either cannot be resolved,
   * marks the task failed with a log entry and throws (no implicit default
   * server or Unit) — mirrors the existing worktree-creation failure
   * pattern.
   *
   * `requestedUnitId` is the Unit id the caller addressed (the `:id` of
   * /api/units/:id/execute|follow-up|resume etc.), which is also the key used
   * for execution logs and the runningExecutions map. It MUST equal the Unit
   * the task actually resolves to (`task.unitId ?? project.defaultUnitId`) —
   * otherwise the task would run with one Unit's runtime while its logs and
   * run registry point at another. A mismatch fails fast instead of silently
   * preferring either side.
   */
  private resolveExecutionEnv(
    task: Task,
    requestedUnitId: number,
    runOf: () => RunRef,
    options?: { preserveStatusOnFailure?: boolean },
  ): { serverName: string; muxWorkspace: string; unit: Unit } {
    const failEnv = (message: string, markFailed: boolean = true): never => {
      this.appendLog(runOf(), requestedUnitId, 'command', { type: 'env_resolution_failed', message });
      if (markFailed && !options?.preserveStatusOnFailure) this.taskRepo.updateStatus(runOf(), 'failed');
      throw new Error(message);
    };

    const serverName = resolveTaskServerName(task, this.projectServerRepo);
    if (!serverName) {
      return failEnv('Cannot resolve execution server: task has no serverName and its project does not have exactly one project_servers entry');
    }

    const project = this.projectRepo.findById(task.projectId);
    const resolvedUnitId = resolveUnitId(task, project);
    if (!resolvedUnitId) {
      return failEnv('Cannot resolve Unit: task has no unitId and its project has no defaultUnitId');
    }

    if (resolvedUnitId !== requestedUnitId) {
      // Request/task disagreement, not a broken task — leave the task status
      // untouched so the caller can simply re-issue against the right Unit.
      return failEnv(`Unit mismatch: request addressed unit ${requestedUnitId}, but task ${task.id} resolves to unit ${resolvedUnitId} (task.unitId ?? project.defaultUnitId). Re-issue the request against unit ${resolvedUnitId}.`, false);
    }

    const unit = this.unitRepo.findById(resolvedUnitId);
    if (!unit) {
      return failEnv(`Unit ${resolvedUnitId} not found`);
    }

    const muxWorkspace = resolveMuxWorkspace(task.projectId, serverName, this.projectServerRepo);
    return { serverName, muxWorkspace, unit };
  }

  /**
   * A failure is recorded on the run this call was writing to, never left to the caller: the run it starts is a new one, and
   * a caller writing to the run it knew would leave the new one working for ever.
   */
  async execute(unitId: number, taskId: number, options?: { force?: boolean }): Promise<void> {
    return this.threadGate.withActive(taskId, () => this.executeLocked(unitId, taskId, options));
  }

  private async executeLocked(unitId: number, taskId: number, options?: { force?: boolean }): Promise<void> {
    const attempt: ExecutionAttempt = { pending: null, started: null, window: null, worktree: null };
    const abortController = new AbortController();
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    this.startingExecutions.set(taskId, { unitId, abortController, settled });
    try {
      await this.runExecution(unitId, taskId, attempt, abortController.signal, options);
    } catch (err) {
      const run = attempt.started ?? attempt.pending;
      if (!run) throw err;
      const recorded = attempt.started ? this.failLeftWorking(attempt.started, unitId, err) : false;
      if (err instanceof StartStoppedError) await this.discardStoppedStart(attempt, unitId);
      throw failedInRun(err, run, { recorded });
    } finally {
      this.startingExecutions.delete(taskId);
      settle();
    }
  }

  /** Asked after each wait of a start, before it goes on to make or send something. */
  private assertStartWanted(taskId: number, signal: AbortSignal): void {
    if (signal.aborted || !this.taskRepo.findById(taskId)) throw new StartStoppedError(taskId);
  }

  /**
   * Closes the window of a stopped start and removes the worktree it made, unless something is in it. A window not seen to
   * close keeps the worktree: the worker may still be writing in it.
   */
  private async discardStoppedStart({ started, window, worktree }: ExecutionAttempt, unitId: number): Promise<void> {
    if (!started) return;
    if (window) {
      const { server, muxWorkspace, windowName, tokenId } = window;
      if (!await this.rollbackWindowAfterPostCreationFailure(started, server, muxWorkspace, windowName, tokenId, 'start_stopped_rollback')) {
        this.unclosedWindows.set(started.taskId, { server, ref: { kind: this.resolveDriver(server).kind, workspace: muxWorkspace, window: windowName } });
        this.appendLog(started, unitId, 'command', { type: 'window_not_closed', window: windowName, worktreePath: worktree?.path ?? null });
        return;
      }
    }
    if (!worktree) return;
    try {
      const kept = await this.getWorktreeService(worktree.server).removeIfClean(worktree.workingDir, worktree.path, false);
      if (kept) this.appendLog(started, unitId, 'command', { type: 'worktree_kept', path: worktree.path, message: kept.reason });
      else this.taskRepo.updateRun(started, { worktreePath: null, worktreeBranch: null });
    } catch (err) {
      this.appendLog(started, unitId, 'command', { type: 'worktree_cleanup_failed', message: err instanceof Error ? err.message : String(err) });
    }
  }

  /**
   * Once no start of the task is under way and its stopped runs have ended: null, or what of a stopped start is not known to
   * have stopped. Asking again looks again.
   */
  async stopSettled(taskId: number): Promise<UnclosedWindowView | null> {
    await this.startingExecutions.get(taskId)?.settled;
    await this.stoppedLoopsEnded(taskId);
    const left = this.unclosedWindows.get(taskId);
    if (!left) return null;
    const row = this.windowRepo.findByTask(taskId).find((w) => isPrimaryTaskWindow(w));
    const unclosed = { threadId: taskId, serverName: left.server.name, windowName: left.ref.window, windowId: row?.id ?? null };
    try {
      if (await this.resolveDriver(left.server).windowExists(left.server, left.ref)) return unclosed;
    } catch (err) {
      console.warn(`[ExecuteTask] window ${left.ref.window} of task ${taskId} could not be looked for: ${err instanceof Error ? err.message : String(err)}`);
      return unclosed;
    }
    this.unclosedWindows.delete(taskId);
    return null;
  }

  /** A run this execution started and did not finish starting must not stay "working": nothing would ever end it. */
  private failLeftWorking(run: RunRef, unitId: number, err: unknown): boolean {
    const status = this.taskRepo.findByRun(run)?.status;
    if (!status || !(NON_TERMINAL_TASK_STATUSES as readonly TaskStatus[]).includes(status)) return false;
    this.taskRepo.updateStatus(run, 'failed');
    this.appendLog(run, unitId, 'status_change', { status: 'failed', message: err instanceof Error ? err.message : String(err) });
    return true;
  }

  /**
   * Keeps a run on the list of running executions while its loop goes on. A loop, and what it does when it fails, never
   * ends in an unhandled rejection: that would end the hub.
   */
  private followLoop(
    unitId: number, execution: Omit<RunningExecution, 'ended'>, loop: () => Promise<void>, failed: (err: Error) => void, after?: () => void,
  ): void {
    let end!: () => void;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    this.runningExecutions.set(unitId, [...(this.runningExecutions.get(unitId) ?? []), { ...execution, ended }]);
    const report = (err: unknown): void => console.error(`[ExecuteTask] the end of the run of task ${execution.taskId} could not be handled`, err);
    void loop()
      .catch(failed)
      .catch(report)
      .finally(() => {
        const remaining = (this.runningExecutions.get(unitId) ?? []).filter((e) => e.runId !== execution.runId);
        if (remaining.length > 0) this.runningExecutions.set(unitId, remaining);
        else this.runningExecutions.delete(unitId);
        end();
        after?.();
      })
      .catch(report);
  }

  /** Waits, for a while at most, for the loops of the task's stopped runs: they still write to its rows. */
  private async stoppedLoopsEnded(taskId: number): Promise<void> {
    const loops = [...this.runningExecutions.values()].flat()
      .filter((execution) => execution.taskId === taskId && execution.abortController.signal.aborted);
    if (loops.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), LOOP_END_WAIT_MS); });
    const outcome = await Promise.race([Promise.all(loops.map((execution) => execution.ended)), waited]);
    clearTimeout(timer);
    if (outcome === 'late') console.warn(`[ExecuteTask] the stopped run of task ${taskId} has not ended after ${LOOP_END_WAIT_MS}ms`);
  }

  /** Before anything of a run is sent, registered or removed after an await: a later run may have taken its place. */
  private assertNotReplaced(run: RunRef): void {
    if (this.taskRepo.isReplaced(run)) throw new RunReplacedError(run.taskId, run.runId);
  }

  /** Nothing is awaited for a task without workflow runs. */
  private assertStepsLetWork(taskId: number): Promise<void> | undefined {
    assertNotOwnedByBatch(taskId, this.taskRepo.batchOwner(taskId));
    const hold = this.taskRepo.stepsHold(taskId);
    return hold ? assertUnitMayWork(taskId, hold, { serverRepo: this.serverRepo, transportFactory: this.transportFactory }) : undefined;
  }

  /** Whether an execution of the task is under way. */
  isExecuting(taskId: number): boolean {
    return this.hasRunningExecution(taskId);
  }

  private async runExecution(unitId: number, taskId: number, attempt: ExecutionAttempt, signal: AbortSignal, options?: { force?: boolean }): Promise<void> {
    const unitForRun = this.unitRepo.findById(unitId);
    if (!unitForRun) throw new Error('Unit not found');

    const task = this.taskRepo.findById(taskId);
    if (!task) throw new TaskNotFoundError();
    assertLegacyStart(task);
    await this.assertStepsLetWork(taskId);
    // An execution refused before it starts makes no run of its own for a legacy task: what it records goes on the run the
    // task shows. A finished steps run is not written to: the refusal goes on the new legacy run this execution would have
    // started (a block that waits for an approval also waits on that run, see the gate).
    const beforeStart = (): RunRef => {
      const current = this.taskRepo.findById(taskId);
      if (current?.runEngine === 'steps') {
        assertLegacyStart(current);
        attempt.pending = this.taskRepo.prepareRun(taskId);
        return attempt.pending;
      }
      attempt.pending = this.taskRepo.currentRun(taskId);
      return attempt.pending;
    };

    // No blunt "task.unitId is required" guard here: resolveExecutionEnv already
    // fails fast (marks the task failed, throws) when neither task.unitId nor
    // project.defaultUnitId resolves to a Unit — same fallback the old
    // workerProfileId resolution used, now merged into Unit (Issue #263 Refine B).
    const { serverName, muxWorkspace, unit } = this.resolveExecutionEnv(task, unitId, beforeStart);

    const serverAtStart = this.serverRepo.findByName(serverName);
    if (!serverAtStart) throw new Error('Server not found');
    // `let`, not `const`: reassigned below (ensureSessionWithLock,
    // createRotatedWindow) to whatever fresher row the isolation lock
    // re-read — explicitly typed `ServerConfig` (not inferred from
    // `findByName`'s nullable return) so TS control-flow narrowing isn't
    // lost the moment this variable is captured by a nested closure below
    // (createRotatedWindow's `create` callback, runExclusiveForTask's
    // callback, ...), which would otherwise re-widen every later use back
    // to `ServerConfig | null`.
    let server: ServerConfig = serverAtStart;

    // Issue #63: detect baseBranch BEFORE the execution gate so the
    // fingerprint includes the auto-detected value. The approval screen
    // computes the same detection, so the hashes match. When detection
    // succeeds and no configured value existed, persist it so all
    // subsequent resolveBaseBranch calls (PhaseLoopRunner re-verification,
    // resume gate checks) return the same value.
    const prelimProjectServer = this.projectServerRepo.find(task.projectId, serverName);
    const prelimProject = this.projectRepo.findById(task.projectId);
    const prelimWorkingDir = prelimProjectServer?.workingDirectory || null;
    const detectedBaseBranch = await resolveAndDetectBaseBranch(
      task, prelimProjectServer, prelimProject,
      this.transportFactory.getTransport(server), prelimWorkingDir,
    );
    if (!detectedBaseBranch && !resolveBaseBranch(task, prelimProjectServer, prelimProject)) {
      this.appendLog(beforeStart(), unitId, 'command', { type: 'base_branch_unresolvable' });
      throw new Error('ベースブランチを自動検出できません。プロジェクトまたはタスクの既定ブランチを設定してください');
    }
    if (detectedBaseBranch && !resolveBaseBranch(task, prelimProjectServer, prelimProject)) {
      this.taskRepo.update(taskId, { baseBranch: detectedBaseBranch });
      task.baseBranch = detectedBaseBranch;
    }

    // Untrusted-input execution gate (Issue #328): must run before the
    // resource guard, before any tmux window, before any worktree, before
    // any secret is injected. Resolves project/projectServer once for reuse
    // below.
    const { project, projectServer } = this.enforceExecutionGate(task, unitId, { operation: 'execute', run: beforeStart }, detectedBaseBranch);

    // リソースひっ迫時はウィンドウ作成前に中断する（タスクは開始前なので status は変更しない）。
    // force 指定（フロントの「それでも実行」）でスキップできる。
    if (options?.force !== true) {
      const resourceStatus = await this.resourceGuard.check(server);
      if (!resourceStatus.ok) {
        this.appendLog(beforeStart(), unitId, 'command', { type: 'resource_guard_blocked', resources: resourceStatus });
        throw new ResourceExhaustedError(server.name, resourceStatus);
      }
      if (resourceStatus.skipped) {
        this.appendLog(beforeStart(), unitId, 'command', { type: 'resource_guard_skipped', reason: resourceStatus.skipped.reason });
      }
    }

    // Change to project working directory (use worktree if possible)
    // allowedRoot is the project's configured working directory — the boundary
    // a caller-supplied task.workingDirectory must not escape (Issue #27:
    // task.workingDirectory comes straight from the API with no path
    // validation beyond shell-metachar rejection, so `..`/absolute-path
    // escapes were previously possible). When the project has no configured
    // working directory there is no boundary to enforce, so containment is
    // skipped and the legacy behavior (run wherever task.workingDirectory
    // points) is preserved rather than guessed at.
    const allowedRoot = projectServer?.workingDirectory || null;
    let workingDir = task.workingDirectory || allowedRoot;
    let effectiveDir = workingDir;

    // Verified before any tmux window is touched (Important review finding):
    // a rejected path used to be discovered only after the pre-existing pane
    // had already been killed and a replacement window created, forcing the
    // catch block to kill that replacement too. Checking containment first
    // means a rejection leaves tmux state untouched and the task simply never
    // starts, instead of destroying and recreating a window for nothing.
    if (task.workingDirectory && allowedRoot) {
      try {
        // Use the resolved (symlink-free) path returned by the check for
        // worktree creation below, not the original task.workingDirectory —
        // otherwise a symlink swapped in between verification and use could
        // still redirect the worktree outside allowedRoot (Issue #27 review
        // finding 2, TOCTOU).
        workingDir = await this.assertDirectoryContained(server, { target: task.workingDirectory, allowedRoot }, 'task working directory');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.appendLog(beforeStart(), unitId, 'command', {
          type: 'working_directory_rejected',
          message,
        });
        this.taskRepo.updateStatus(beforeStart(), 'failed');
        throw new Error(`Task working directory rejected: ${message}`);
      }
    }

    // A Windows host starts the worker as the first pane of the task's window (not typed into a shell), so the window needs the worker's
    // launch, and the worktree it starts in, when it is created. Both are decided before anything is touched: a launch that cannot be
    // started that way, or a server that would need the code distribution (closed on Windows, #464), refuses here.
    const startedAsProgram = workerStartsAsProgram(this.transportFactory.hostProfileFor(server));
    const launchPlan = planNewWorkerLaunch(unit, this.sessionStrategyFactory);
    if (startedAsProgram) {
      if (isDistributionRequired(server, projectServer)) assertHostFeature(this.transportFactory.hostProfileFor(server), 'codeDistribution', 'Running a task on a server that needs the code distribution');
      if (launchPlan) launchArgv(launchPlan.launch);
    }
    const prepared: { worktree: WorktreeInfo | null; run: RunRef | null } = { worktree: null, run: null };
    // The branch name's slug comes from an LLM call: made here, not inside the per-server lock the worktree is made under.
    const worktreeSlug = startedAsProgram && workingDir ? await generateTaskSlug(this.taskRepo, this.contentExtractor, task) : null;

    // Ensure tmux session exists. This bootstrap window (if the session
    // doesn't exist yet) is immediately abandoned in favor of the real task
    // window created below — it deliberately gets no task token (issuing/
    // rotating one for a window nobody uses would be pointless). It IS still
    // routed through `ensureSessionWithLock`'s `isolationMaskForServer`
    // (Issue #29 review, 11th pass, Critical finding 1 — not a bare `{}`,
    // and NOT `uiTokenEnvForServer` either, since this is a TASK session and
    // must never inject the live operator UI token the way
    // `uiTokenEnvForServer` does for a non-isolated server): a bare `{}`
    // injects nothing itself, but does nothing to mask a credential the
    // pane inherits anyway — either from the tmux SESSION's own leftover
    // env, or from the tmux SERVER process's own env (the remote agent
    // process's env, for an `agent`-type server) — so an isolated server
    // still needs the explicit mask here exactly like every other
    // window-creation call site does.
    //
    // Routed through ensureSessionWithLock (Issue #29 review, 10th pass,
    // Critical finding 1): the existence check AND the createSession call
    // both now run inside `serverIsolationLock`, against a `server` row
    // re-read only once the lock is held — never against the `server`
    // resolved above, which a concurrent isolation PUT may have already
    // superseded. `server` is reassigned to the fresh row so every
    // subsequent use in this function (including the real task-window
    // creation below) sees it too.
    this.assertStartWanted(taskId, signal);
    let sessionResult: { created: boolean; server: ServerConfig };
    try {
      sessionResult = await ensureSessionWithLock(this.resolveDriver(server), this.serverIsolationLock, server, muxWorkspace);
    } catch (err) {
      this.failOnServerSnapshotMismatch(err, beforeStart, unitId);
      throw err;
    }
    server = sessionResult.server;
    if (sessionResult.created) {
      await sleep(500);
    }

    // Kill existing task window if leftover, and confirm it's actually gone
    // BEFORE the token rotation below (Issue #28 third-party review,
    // execute() rollback-safety finding): this used to be an unconditional
    // best-effort `catch {}` with nothing gating the rotation that followed
    // — a kill failure left a still-live pane while a fresh token was issued
    // anyway. confirmOldWindowGone throws (aborting execute() before any
    // rotation happens) when a task-owned old window survives the kill.
    //
    // kind MUST be 'window', not 'pane' (Issue #28 third-party review finding
    // 1): a task window can hold multiple panes (e.g. a split terminal the
    // user opened alongside the worker pane), and killPane only kills the
    // active pane. A surviving sibling pane would still be authenticated
    // with the token this rotation is about to revoke, and the old task
    // window would linger alongside the freshly-created one instead of being
    // replaced by it.
    // The whole confirm-kill -> rotate-token -> create -> persist span runs
    // under a per-task lock (Issue #28 third-party review, design v3 §2):
    // without it, a concurrent rotation for this same task (e.g. a respawn
    // triggered from the UI while this execute() is still creating its
    // window) could issue a newer generation that revokes THIS generation
    // before it gets persisted below — see runExclusiveForTask's doc comment
    // in WindowRotation.ts.
    let windowName: string;
    let windowLabel: string;
    let tokenId: number;
    let createdServer: ServerConfig;
    // Reassigned by reverifyGateInLock's preCheck below with the
    // project/projectServer snapshot the in-lock gate re-verification
    // actually ran against (Issue #87 16th-round review, Important finding
    // 2) — falls back to the pre-lock `project`/`projectServer` (from
    // `enforceExecutionGate` above) only if the lock is somehow never
    // acquired (e.g. `runExclusiveForTask`/`withServerLock` throwing before
    // reaching `reverifyGateInLock`, in which case execute() never reaches
    // the distribution call below anyway).
    let lockedProject = project;
    let lockedProjectServer = projectServer;
    const launch: LaunchValues = { task, unit, sidekicks: freezeSidekicks(this.sidekickLoader), serverName, linked: projectServer !== null, allowedRoot, workingDir };
    try {
      ({ windowName, windowLabel, tokenId, server: createdServer } = await runExclusiveForTask(taskId, async () => {
        // Task/tmux state is re-read HERE, inside the lock (Issue #28
        // third-party review, TOCTOU finding) — not taken from the `task`
        // captured before this lock was even queued for. Without this, a
        // second execute()/followUp() queued behind this one on
        // runExclusiveForTask still decides what to kill using the SAME
        // stale `task.tmuxWindow` its own pre-lock snapshot had, i.e. the
        // window that existed before EITHER call started — not the window
        // this call is about to create. Concretely: call A (this one) creates
        // generation A's window; call B, still holding its own stale
        // snapshot, sees that same old (pre-A) window as "the" window to
        // kill, finds it already gone (or races the kill against A live),
        // and creates generation B — whose issueNextGeneration() revokes
        // generation A regardless, since A's window was never what B tried
        // to kill. Generation A's pane is now orphaned with a dead token.
        // Re-fetching `currentTask` here means each queued rotation always
        // targets whatever the immediately-prior rotation for this task
        // actually persisted.
        const currentTask = this.taskRepo.findById(taskId);
        if (!currentTask) throw new Error(`Task ${taskId} not found`);
        // Another run may have become the current one between the entry check and this lock; a steps run is never
        // replaced by a legacy start, and its window must not be closed before refusing.
        assertLegacyStart(currentTask);

        // Issue #29 review, 14th pass, Important finding 1: the per-server
        // isolation lock is now acquired — and `server`'s snapshot verified
        // against the freshly re-read row — BEFORE the old window is
        // killed, not after. This used to kill the old window using the
        // (possibly stale) `server` argument from before either lock was
        // even queued for, and only reached the snapshot check afterwards
        // inside `createRotatedWindow` — so a mismatch aborted AFTER the
        // kill had already run, leaving `tmuxWindow` pointing at a
        // now-dead window with no replacement ever created. `withServerLock`
        // performs the lock+refetch+snapshot-check first; the kill and the
        // window creation both run inside its callback, against the same
        // `freshServer` row, so a mismatch now aborts before anything is
        // killed.
        const { windowName: newWindowName, label: newWindowLabel, tokenId: newTokenId, server: newServer, ref: newWindowRef } = await withServerLock(this.serverIsolationLock, server, true, async (freshServer) => {
          // Before the old window goes: a launch that cannot be made leaves its worker running. Asked again at the start itself.
          assertLaunchValuesHold(this.projectServerRepo, launch);
          if (currentTask.tmuxWindow) {
            const killDriver = this.resolveDriver(freshServer);
            const preWorkspaces = await killDriver.listWorkspaces(freshServer);
            // The old window lives in the mux its primary row says (rows without one are tmux; no row = tmux).
            const primaryRow = this.windowRepo.findByTask(taskId).find((w) => isPrimaryTaskWindow(w));
            const oldKind = await resolveStoredWindowKind(this.muxDriverRegistry, freshServer, primaryRow, muxWorkspace, currentTask.tmuxWindow);
            // misao stores the window id in tmuxWindow (and the primary row's mux_ref) and windows
            // can be renamed across workspaces: match the id exactly, in every workspace. tmux
            // matches the window name inside the task's (tmux) workspace only.
            const findMisaoOldWindow = () => {
              const oldRef = taskWindowRef(currentTask, primaryRow, muxWorkspace, oldKind);
              return preWorkspaces.flatMap((ws) => ws.windows).find((w) => oldRef !== null && w.ref !== undefined && isSameWindow(w.ref, oldRef));
            };
            const oldWin = oldKind === 'misao'
              ? findMisaoOldWindow()
              : preWorkspaces.find((ws) => ws.name === muxWorkspace && (ws.kind ?? oldKind) === oldKind)?.windows.find((w) => w.name === currentTask.tmuxWindow);
            // The server lock and the listing were waited for: another run may be the current one by now, and its task's window stays.
            const beforeClosing = this.taskRepo.findById(taskId);
            if (!beforeClosing) throw new StartStoppedError(taskId);
            assertLegacyStart(beforeClosing);
            this.assertStartWanted(taskId, signal);
            await confirmOldWindowGone(
              killDriver,
              freshServer,
              oldWin ? { kind: 'window' as const, ref: oldWin.ref ?? { kind: oldKind, workspace: muxWorkspace, window: String(oldWin.index) } } : null,
              task.id,
            );
            if (oldWin) await sleep(300);
          }

          // Create a new tmux window for the task — this call is the actual
          // window-generation point, so it's the one that rotates the task
          // token (TaskPaneEnvironmentService.buildEnvForNewWindow; design v3
          // §2). createRotatedWindowInLock revokes the freshly-issued
          // generation if creation fails, whether by throwing (local
          // transport) or resolving with a non-zero exit code (agent
          // transport — see WindowRotation.ts's doc comment; Issue #28
          // third-party review finding).
          const execDriver = this.resolveDriver(freshServer);
          // A host that starts the worker as a program makes the worktree first, after the old window is gone (a process still running in
          // the old worktree would keep Windows from removing it) and before the new window (which starts in it). It is made inside the
          // window creation, after the gate was verified again against this locked server and its project snapshot (`preCheck` below), so a
          // refused run leaves the worktree as it was. Still under the server lock: the old window's close, the gate's snapshot and the new
          // window must see one server row, and a worktree made outside it could be removed or replaced by the next run in between.
          try {
            return await createRotatedWindowInLock(this.paneEnvService, freshServer, currentTask, 'execute_create_failed', async (fs, env) => {
              let program: PaneProgram | undefined;
              if (startedAsProgram) {
                if (workingDir) {
                  const configuredBranch = resolveBaseBranch(task, lockedProjectServer, lockedProject);
                  prepared.worktree = await createTaskWorktree(this.worktreeDeps, {
                    server: fs, run: prepared.run!, task, unitId, workerType: unit.workerType, workingDir, allowedRoot, rules: unitWorktreeRules(this.taskRepo.stepsHold(task.id)),
                    baseBranch: configuredBranch ? canonicalizeBaseBranch(configuredBranch) : detectedBaseBranch!, distStatus: null, slug: worktreeSlug,
                  }, async () => {});
                }
                if (launchPlan) program = await programFor(launchPlan.launch, prepared.worktree?.path ?? null, () => this.transportFactory.getFileOps(fs), (spec) => this.transportFactory.getTransport(fs).run(spec));
              }
              // The worker is the window's first process: the host's Claude Code settings are prepared before the window exists.
              if (startedAsProgram) await this.prepareClaudeLaunchFor(fs, unit, prepared.run!, unitId);
              const { ref: createdRef, result, windowName: displayName } = await execDriver.openWindow(fs, muxWorkspace, taskResourceName(task.id), { extraEnv: env, ...(program ? { program } : {}) });
              return { result, windowName: createdRef.window, ref: createdRef, label: displayName ?? createdRef.window };
            },
              (fs) => {
                this.assertStartWanted(taskId, signal);
                assertLaunchValuesHold(this.projectServerRepo, launch);
                this.reverifyGateInLock(currentTask, unitId, { operation: 'execute', run: beforeStart }, fs, detectedBaseBranch);
                // Only now, past every check, does the execution start: a refused one leaves no run of its own behind.
                // What is about to be launched passes the same gate with the values read before the lock (`launch`), so that an
                // approval given to newer content does not start older content; it is what the run keeps as its snapshot, and
                // what everything from here on is made from.
                const { status, pendingOperation, executionApprovedFingerprintHash, inputTrust } = currentTask;
                const launchTask = { ...launch.task, status, pendingOperation, executionApprovedFingerprintHash, inputTrust };
                const launched = this.reverifyGateInLock(launchTask, unitId, { operation: 'execute', run: beforeStart }, fs, detectedBaseBranch, undefined, undefined, launch);
                lockedProject = launched.project;
                lockedProjectServer = launched.projectServer;
                prepared.run = this.taskRepo.startRun(taskId, { unitId: unit.id, serverName });
                attempt.started = prepared.run;
                const snapshotId = this.taskRepo.recordSnapshot(prepared.run, buildExecutionSnapshot(launched.manifest, launch.task.sourceRef, launch.sidekicks));
                if (snapshotId !== null && currentTask.executionApprovedFingerprintHash === hashExecutionManifest(launched.manifest)) {
                  this.taskRepo.approveSnapshot(prepared.run, snapshotId);
                }
                this.turnRepo.supersedeRunning(taskId);
              },
            );
          } catch (err) {
            // Still inside this task's lock: the worktree and its record are gone before the next run of the task can look at them.
            if (prepared.run) await this.discardPreparedWorktree(prepared.run, unitId, freshServer, workingDir, prepared.worktree);
            throw err;
          }
        });

        // The window's identity is saved with the task in one synchronous step (no await between the two writes):
        // a task whose `tmuxWindow` is set while no primary window row carries its `mux_ref` would be read as a tmux
        // window by everything that reads stored data. The row is completed (working directory, label) further down.
        this.registerCreatedPrimaryWindow(taskId, newServer.name, newWindowRef ?? { kind: this.resolveDriver(newServer).kind, workspace: muxWorkspace, window: newWindowName }, newWindowLabel ?? newWindowName, unit);
        this.taskRepo.updateRun(prepared.run!, { status: 'in_progress', tmuxWindow: newWindowName });
        // `server` is returned too (Issue #29 review, 10th pass, Important
        // finding 3) — the lock re-read and actually created the window
        // with this row; everything execute() does past this point
        // (resolvePaneId, the worktree transport, the rollback's killWindow)
        // must keep using it, not the (possibly now-stale) `server` this
        // closure captured from its own outer scope.
        return { windowName: newWindowName, windowLabel: newWindowLabel ?? newWindowName, tokenId: newTokenId, server: newServer };
      }));
    } catch (err) {
      if (err instanceof TaskWorktreeError) {
        // The same end a POSIX run's worktree failure has: the task failed (no window exists to roll back).
        this.taskRepo.updateStatus(prepared.run ?? beforeStart(), 'failed');
        throw err;
      }
      if (this.failOnServerSnapshotMismatch(err, () => prepared.run ?? beforeStart(), unitId)) throw err;
      // Issue #29 Step 3a review, Important finding 2: reverifyGateInLock
      // (run as this window creation's `preCheck`, above) throws the SAME
      // ExecutionGate* errors enforceExecutionGate() throws pre-lock — these
      // must survive identity-intact for replyToExecutionGateError()
      // (routes.ts) to translate correctly, not be swallowed into the
      // generic "Failed to create tmux window" wrap below.
      if (err instanceof ExecutionGateDeniedError || err instanceof ExecutionGatePendingApprovalError) throw err;
      if (err instanceof RunEngineUnsupportedError || err instanceof StartStoppedError) throw err;
      if (err instanceof LaunchValuesGoneError) {
        this.appendLog(beforeStart(), unitId, 'command', { type: 'launch_aborted', message: err.message });
        throw err;
      }
      throw new Error(`Failed to create task window: ${err instanceof Error ? err.message : err}`);
    }
    server = createdServer;
    const run = prepared.run!;
    attempt.window = { server, muxWorkspace, windowName, tokenId };
    // The window of the start before was seen to be gone before this one was made.
    this.unclosedWindows.delete(taskId);
    if (prepared.worktree && workingDir && !task.worktreePath) attempt.worktree = { server, workingDir, path: prepared.worktree.path };
    this.assertStartWanted(taskId, signal);

    const executeDriver = this.resolveDriver(server);
    const ref: MuxRef = { kind: executeDriver.kind, workspace: muxWorkspace, window: windowName };
    const windowTarget = muxWindowTarget(ref);
    const handle = await executeDriver.resolvePane(server, ref, 1);

    // Issue #63: baseBranch was already detected and persisted BEFORE
    // enforceExecutionGate, but that used pre-lock snapshots. Re-resolve
    // from the locked row: resolveBaseBranch returns the persisted value
    // (execute() persisted it above), or, as a safety net, falls back to
    // the pre-lock detection.
    const configuredBranch = resolveBaseBranch(task, lockedProjectServer, lockedProject);
    const baseBranch = configuredBranch ? canonicalizeBaseBranch(configuredBranch) : detectedBaseBranch!;

    // Fetch distribution (Issue #87 Phase 1: isolated servers, unconditionally
    // — they hold no git credentials of their own, so distribution is not
    // optional there. Issue #87 Phase 2: generalized to any non-`local`
    // server via the project's own `distribute_code` opt-in, for instant
    // dev-environment provisioning without hub-side credentials on the
    // target. `local` is always excluded — that server IS the hub, so
    // "distributing" to it is meaningless.)
    //
    // Extracted into performDistribution() (Issue #87 13th-round review,
    // Important finding 1): TaskRestoreService.restore() shares this exact
    // prerequisite-check-and-distribute sequence, so a task restored on an
    // isolated/distribute_code server goes through the same distribution a
    // fresh execute() would, instead of silently recreating its worktree
    // from whatever stale content happens to already be at `workingDir`.
    // Rollback (window/token teardown) and task-status handling stay HERE —
    // restore()'s own failure handling differs enough (a single outer
    // try/catch spanning window+worktree creation) that folding it into the
    // shared helper would either lose information this call site uses or
    // force restore() to adopt a rollback shape it doesn't have.
    // Issue #87 review follow-up (Important finding 1): persist the
    // distribution TARGET before performDistribution() may mutate the
    // remote working directory, not only after it returns successfully.
    // Writing only on success (the old code below) left a window — a crash,
    // or a thrown error, between a successful distribute() and that write —
    // where `distributionRepositoryId` still held whatever a PRIOR run
    // recorded (or null). A later resume/restore that trusts this column
    // (resolveRecordedDistributionRepositoryEntry) could then validate/push
    // a working tree THIS run actually populated from target B against a
    // stale recorded target A.
    //
    // Issue #87 review follow-up (second round, Important finding 1): that
    // first fix wrote this record BEFORE `performDistribution()` even ran —
    // too early. `performDistribution()` itself starts with several
    // prerequisite checks (`service_not_wired`/`no_working_dir`/
    // `no_distribution_repository`/`distribution_repository_not_found`/
    // `no_token`/`identity_unresolvable`, DistributionHelper.ts) that never
    // touch the remote. If a re-execution targets a DIFFERENT repository
    // than the one a prior run actually distributed, and this run then
    // fails one of those checks, the working directory is left exactly as
    // the prior run left it (repository A) while the record above would
    // already have been overwritten to name the new target (repository B) —
    // the record would point at a repository the working directory was
    // never populated from, and a later resume/push could validate/push
    // A's content against B. So the write is now done via
    // `onBeforeDistribute`, a callback `performDistribution()` invokes
    // itself, exactly once, immediately before the one call that can
    // actually mutate the remote — i.e. only after every prerequisite check
    // has passed. A prerequisite failure therefore leaves the previous
    // record untouched. See `onBeforeDistribute`'s doc comment in
    // DistributionHelper.ts. `TaskRestoreService.restore()` mirrors this
    // same ordering.
    this.assertNotReplaced(run);
    const distOutcome: DistributionOutcome = await performDistribution({
      server,
      projectServer: lockedProjectServer,
      project: lockedProject,
      workingDir,
      baseBranch,
      taskBranch: task.branch,
      transportFactory: this.transportFactory,
      projectRepo: this.projectRepo,
      fetchDistributionService: this.fetchDistributionService,
      onBeforeDistribute: (repositoryId) => {
        this.taskRepo.updateRun(run, { distributionRepositoryId: repositoryId });
      },
    });
    if (distOutcome.required && !distOutcome.ok) {
      this.appendLog(run, unitId, 'command', { type: 'fetch_distribution_failed', error: distOutcome.message });
      const rollbackReason = distOutcome.stage === 'distribute_failed'
        ? 'fetch_distribution_failed_rollback'
        : distOutcome.stage === 'stale_local_branch'
          ? 'fetch_distribution_stale_local_branch_rollback'
          : 'fetch_distribution_prereq_failed_rollback';
      await this.rollbackWindowAfterPostCreationFailure(run, server, muxWorkspace, windowName, tokenId, rollbackReason);
      // No write here — and whether one already happened depends on which
      // stage failed. `onBeforeDistribute` (passed to `performDistribution`
      // above) only fires once every prerequisite check has passed, right
      // before the actual `distribute()` call:
      // - A pure prerequisite failure (`service_not_wired`/`no_working_dir`/
      //   `no_distribution_repository`/`distribution_repository_not_found`/
      //   `no_token`/`identity_unresolvable`) never reached that point —
      //   `onBeforeDistribute` did NOT fire, so whatever a PRIOR run
      //   recorded is still there, untouched, correctly describing the
      //   working directory's actual (unchanged-by-this-run) content.
      // - `distribute_failed`/`stale_local_branch` fail AFTER
      //   `onBeforeDistribute` already fired — the record already names
      //   what THIS run attempted to distribute, which is either what's
      //   actually on disk now or a broken worktree that must be
      //   re-validated/failed-closed against that SAME repository.
      throw new Error(distOutcome.message);
    }
    if (distOutcome.required) {
      this.appendLog(run, unitId, 'command', { type: 'fetch_distributed', sha: distOutcome.sha, bundleType: distOutcome.bundleType });
      // Already persisted via `onBeforeDistribute` inside
      // `performDistribution()` (see above) — `distOutcome.repositoryId` is
      // always the same id resolved there, so writing it again here would
      // only be a redundant, idempotent duplicate of the SAME record. Not
      // repeated, to keep this a single source of truth rather than two
      // write sites that could drift.
    } else {
      // Issue #87 review follow-up, Important finding 4, superseded by Issue
      // #87 review (forge/87-mirror follow-up), Important finding 3: this run
      // did NOT distribute — but `required: false` only means "not required
      // THIS run", not "the working directory holds nothing from a past
      // distribution". Unconditionally clearing here (the previous fix) broke
      // exactly the common case of disabling `distributeCode` on a server that
      // had already distributed: the checkout stays on disk, the worktree
      // created right below still comes from it, but every downstream
      // consumer of `task.distributionRepositoryId`
      // (`resolveRecordedDistributionRepositoryEntry`) fell back to
      // `project.repositories[0]` — silently retargeting push/PR verification
      // at a different repository than what's actually checked out.
      //
      // `shouldClearRecordedDistributionRepository` (DistributionHelper.ts)
      // only returns `true` when it has positive evidence this run's server
      // does NOT hold the recorded repository's distributed content (no
      // matching `distribution_state` row) — the case Important finding 4
      // above was actually guarding against (server switched away from
      // isolated/distribute_code). When it cannot tell (`distributionStateRepo`
      // not wired), the record is left untouched — "insufficient information
      // fails toward keeping the record", not toward clearing it.
      if (this.distributionStateRepo && shouldClearRecordedDistributionRepository(this.distributionStateRepo, server.name, task.distributionRepositoryId)) {
        this.taskRepo.updateRun(run, { distributionRepositoryId: null });
      }
    }
    // Tracks fetch distribution's outcome this call (null when distribution
    // did not run, e.g. a `local` server, or an agent/ssh server whose
    // project_servers row has distribute_code off) — see
    // resolveWorktreeCreateBaseBranch's doc comment for why this decides
    // whether worktree creation below resolves `origin/<baseBranch>` instead
    // of the plain `baseBranch`.
    const distStatus: 'distributed' | 'already_current' | null = distOutcome.required ? distOutcome.distStatus : null;
    this.assertStartWanted(taskId, signal);

    if (startedAsProgram) {
      // The worktree was made before the window (see the window creation above): the window already starts in it.
      if (prepared.worktree) effectiveDir = prepared.worktree.path;
    } else if (workingDir) {
      this.assertNotReplaced(run);
      const wt = await createTaskWorktree(this.worktreeDeps, {
        server, run, task, unitId, workerType: unit.workerType, workingDir, allowedRoot, baseBranch, distStatus, slug: null, rules: unitWorktreeRules(this.taskRepo.stepsHold(task.id)),
      }, async ({ reason }) => {
        // The window (and its token generation) exists already: it is rolled back with the worktree step's failure. A rejected path
        // also clears the worktree fields the task never got permission to keep.
        await this.rollbackWindowAfterPostCreationFailure(run, server, muxWorkspace, windowName, tokenId, reason,
          reason === 'worktree_path_rejected_rollback' ? { worktreePath: null, worktreeBranch: null } : undefined);
      });
      effectiveDir = wt.path;
      if (!task.worktreePath) attempt.worktree = { server, workingDir, path: wt.path };
      this.assertStartWanted(taskId, signal);

      try {
        // effectiveDir is a resolved (symlink-free) real path (see PathContainment.ts) and is shell-quoted before it is typed into the
        // pane: an unquoted real path can contain shell metacharacters via a maliciously named directory inside the allowed root
        // (Issue #27: cd command injection). `--` guards against a leading `-` being read as a cd option.
        await this.resolveDriver(server).sendKeysToHandle(server, handle, [this.dialectOf(server).changeDirectory(effectiveDir), 'Enter']);
        await sleep(500);
      } catch {}
    }

    // The rows and the window are the task's, whichever run holds it: a run replaced during the steps above stops here.
    this.assertNotReplaced(run);

    // Clean up stale task-owned window rows before completing the new one.
    // Stale primary rows are removed; the row `registerCreatedPrimaryWindow` saved for THIS window right after it was
    // created is completed below instead of being replaced.
    // Non-primary rows are removed only when their tmux pane no longer exists.
    let createdPrimaryRowId: number | null = null;
    for (const w of this.windowRepo.findByTask(taskId)) {
      if (w.ownerType !== 'task') continue;
      if (w.isPrimary) {
        if (w.tmuxTarget === windowTarget && w.muxRef && createdPrimaryRowId === null) createdPrimaryRowId = w.id;
        else this.windowRepo.remove(w.id);
        continue;
      }
      if (w.sleeping) continue;
      try {
        const windowDriver = this.resolveDriver(server);
        let alive: boolean;
        if (w.muxRef) {
          alive = await windowDriver.windowExists(server, w.muxRef);
        } else {
          const resolved = await windowDriver.resolveRef(server, w.tmuxTarget);
          alive = resolved ? await windowDriver.windowExists(server, resolved) : true;
        }
        if (!alive) this.windowRepo.remove(w.id);
      } catch {
        // checkPaneExists failed — keep the row rather than risk deleting a live window
      }
    }

    const windowType = unit.workerType ? 'agent' as const : 'terminal' as const;

    const launchCommandOfWindow = buildWorkerLaunchCommand(unit.workerType, unit.workerModel, unit.workerExtraArgs, this.dialectOf(server));
    let windowRowId: number;
    if (createdPrimaryRowId !== null) {
      windowRowId = createdPrimaryRowId;
      this.windowRepo.update(windowRowId, {
        muxRef: ref,
        label: windowLabel,
        windowType,
        workerType: unit.workerType,
        workerModel: unit.workerModel,
        launchCommand: launchCommandOfWindow,
        workingDirectory: effectiveDir || null,
        sleeping: false,
      });
    } else {
      windowRowId = this.windowRepo.add({
        ownerType: 'task',
        projectId: null,
        taskId,
        serverName,
        tmuxTarget: windowTarget,
        muxRef: ref,
        label: windowLabel,
        isPrimary: true,
        windowType,
        workerType: unit.workerType,
        workerModel: unit.workerModel,
        agentSessionId: null,
        launchCommand: launchCommandOfWindow,
        workingDirectory: effectiveDir || null,
        paneLayout: null,
        sleeping: false,
      });
    }
    await labelAddedWindowOrRemove(this.resolveDriver(server), server, ref, { windowId: windowRowId, taskId }, this.windowRepo);

    // Launch worker command
    if (launchPlan) {
      const { launch: effectiveLaunch, sessionId, strategy } = launchPlan;
      if (sessionId !== null) {
        this.taskRepo.updateRun(run, { agentSessionId: sessionId });

        const taskWindows = this.windowRepo.findByTask(taskId);
        const primaryWin = taskWindows.find((w) => w.isPrimary);
        if (primaryWin) {
          this.windowRepo.update(primaryWin.id, { agentSessionId: sessionId });
        }

        if (strategy.needsPostLaunchScan) {
          const scanServer = server;
          const scanWindowRepo = this.windowRepo;
          const scanTaskRepo = this.taskRepo;
          const scanPrimaryWinId = primaryWin?.id;
          (async () => {
            const launchTime = new Date();
            for (let attempt = 0; attempt < 3; attempt++) {
              await sleep(10_000);
              const scannedId = await strategy.scanSessionId(scanServer, effectiveDir ?? null, launchTime).catch((err: unknown) => {
                console.warn(`[ExecuteTask] session scan on server "${scanServer.name}" failed (task ${taskId})`, err);
                return null;
              });
              if (scannedId) {
                const assignedW = scanWindowRepo.findAgentSessionIdsByServer(scanServer.name);
                const assignedT = scanTaskRepo.findAgentSessionIdsByServer(scanServer.name);
                if (assignedW.has(scannedId) || assignedT.has(scannedId)) {
                  strategy.excludeSessionId?.(scannedId);
                  continue;
                }
                scanTaskRepo.updateRun(run, { agentSessionId: scannedId });
                if (scanPrimaryWinId) {
                  scanWindowRepo.update(scanPrimaryWinId, { agentSessionId: scannedId });
                }
                break;
              }
            }
          })().catch((err: unknown) => console.warn(`[ExecuteTask] the session ID of task ${taskId} was not recorded`, err));
        }
      }
      const runtime = this.runtimeRegistry.get(unit.workerRuntime);
      if (shouldSupervise(server.type, windowType, ref.kind)) {
        this.supervisorRegistry.clearExitMarker(server.name, windowTarget);
      }
      const launchPrimaryWin = this.windowRepo.findByTask(taskId).find((w) => w.isPrimary);
      if (!startedAsProgram) await this.prepareClaudeLaunchFor(server, unit, run, unitId);
      this.assertNotReplaced(run);
      try {
        const actualCommand = await runtime.launch({
          server, handle, driver: executeDriver, supervisorTarget: windowTarget, run, unitId,
          windowKind: ref.kind,
          windowId: launchPrimaryWin?.id,
          windowType,
          workerExecutionMode: unit.workerExecutionMode,
          effectiveLaunchCommand: renderLaunchLine({ ...effectiveLaunch, env: undefined }, this.dialectOf(server)),
          asksShellFirst: effectiveLaunch.noDaemonIfSupported === true,
          childEnv: effectiveLaunch.env,
          dialect: this.dialectOf(server),
          agentKind: tuiAgentKindOfWorkerType(unit.workerType),
          startedAsProgram,
        });
        this.appendLog(run, unitId, 'command', { type: 'worker_launch', command: actualCommand });
      } catch (launchErr) {
        if (launchErr instanceof RunReplacedError) throw launchErr;
        this.assertStartWanted(taskId, signal);
        if (launchErr instanceof TuiNotReadyError && launchErr.reason === 'bypass_permissions_dialog') {
          this.appendLog(run, unitId, 'command', {
            type: 'bypass_permissions_dialog',
            message: 'Claude Code の Bypass Permissions mode の確認ダイアログで起動が停止しました。対象ホストで claude --dangerously-skip-permissions を一度起動して受け入れるか、~/.claude/settings.json に "skipDangerousModePermissionPrompt": true を追加してください（Claude Code 2.0.x は ~/.claude.json の "bypassPermissionsModeAccepted": true）',
          });
          this.logWorkerNotReady(run, unitId, launchErr);
          this.taskRepo.updateStatus(run, 'failed');
          return;
        }
        if (launchErr instanceof TuiNotReadyError && launchErr.reason === 'trust_dialog') {
          this.appendLog(run, unitId, 'command', {
            type: 'claude_trust_dialog_detected',
            message: `Claude Code の信頼確認ダイアログで起動が停止しました。作業ディレクトリ ${effectiveDir || workingDir} を信頼済みにしてください`,
          });
          this.logWorkerNotReady(run, unitId, launchErr);
          this.taskRepo.updateStatus(run, 'failed');
          return;
        }
        const notReady = workerNotReadyReason(launchErr);
        if (notReady) {
          // The worker is not at its input screen (back at a shell, a dialog this does not name, never ready): no prompt is sent.
          this.appendLog(run, unitId, 'command', { type: 'worker_not_ready', reason: notReady, message: (launchErr as Error).message });
          this.logWorkerNotReady(run, unitId, launchErr);
          this.taskRepo.updateStatus(run, 'failed');
          return;
        }
        this.appendLog(run, unitId, 'command', { type: 'worker_launch_failed', message: (launchErr as Error).message });
      }
    }

    this.assertStartWanted(taskId, signal);
    const abortController = new AbortController();
    this.appendLog(run, unitId, 'status_change', { status: 'started' });

    const effectiveSelfReviewMax = task.selfReviewMaxAttempts ?? unit.selfReviewMaxAttempts;

    // Issue #87 review (forge/87-mirror follow-up), Important finding 1:
    // resolve the distribution repository ONCE here, against the LOCKED
    // `lockedProject`/`lockedProjectServer` snapshot `performDistribution()`
    // itself distributed against (see their declaration comment above), and
    // pass it into the state machine loop instead of letting it re-derive
    // its own (possibly-since-changed) project/projectServer read — see
    // `PhaseLoopRunner.stateMachineLoop`'s `distributionRepoEntry` parameter
    // doc comment for the full rationale.
    const distributionRepoEntry = resolveExecutionRepositoryEntry(server, lockedProjectServer, lockedProject);
    // Issue #87 review (forge/87-mirror follow-up), Important finding 2
    // (second round): computed against the SAME locked `lockedProjectServer`
    // snapshot as `distributionRepoEntry` above, so PhaseLoopRunner's
    // fail-closed pushing-probe check can never disagree with what was
    // actually true when this run's distribution ran — see
    // `PhaseLoopRunner.stateMachineLoop`'s `distributionRequired` parameter
    // doc comment.
    const distributionRequired = isDistributionRequired(server, lockedProjectServer);

    this.followLoop(
      unitId,
      { taskId, runId: run.runId, abortController, handle, muxRef: ref, serverName },
      () => this.phaseLoopRunner.stateMachineLoop(
        { ...unit, selfReviewMaxAttempts: effectiveSelfReviewMax },
        serverName,
        { ...task, run },
        server,
        handle,
        executeDriver,
        abortController.signal,
        windowTarget,
        distributionRepoEntry,
        distributionRequired,
        { task: launch.task, project: lockedProject, projectServer: lockedProjectServer, sidekicks: launch.sidekicks },
    ),
      (err) => {
        this.appendLog(run, unitId, 'status_change', { status: 'error', message: err.message });
        this.taskRepo.updateStatus(run, 'failed');
      },
      () => {
        // Issue #87 review (forge/87-mirror follow-up), Minor finding 3:
        // reuse the SAME `distributionRepoEntry` already resolved above
        // against the fully-locked `lockedProject`/`lockedProjectServer`
        // snapshot, instead of re-deriving it here by mixing
        // `lockedProjectServer` with the pre-lock `project` — a
        // pre-lock/post-lock mismatch could otherwise resolve the final PR
        // reference against a different repository than the one this run
        // actually distributed/pushed to. See `resolveExecutionRepositoryEntry`'s
        // doc comment.
        const repo = distributionRepoEntry ? this.projectRepo.findRepositoryById(distributionRepoEntry.id) : undefined;

        // Collect final git info (changed files + PR URL)
        void (async () => {
          try {
            const currentTask = this.taskRepo.findByRun(run);
            const wtPath = currentTask?.worktreePath;
            const wtBaseBranch = currentTask?.baseBranch;
            const wtBranch = currentTask?.worktreeBranch;
            const ws = this.getWorktreeService(server);

            if (wtPath && await ws.exists(wtPath)) {
              const updates: TaskRunUpdate = {};
              // worktreeBranch, not branch — same self-invalidation reasoning
              // as the worktree-creation write above: this async tail runs
              // for every completed/failed run of an already-approved task,
              // so writing the resolved branch back into the
              // approval-fingerprinted `branch` field would invalidate the
              // NEXT operation's (e.g. a follow-up's) approval on every
              // ordinary run.
              const branch = await ws.getBranch(wtPath);
              if (branch) updates.worktreeBranch = branch;
              if (wtBaseBranch) {
                const changedFiles = await ws.getDiff(wtPath, wtBaseBranch);
                if (changedFiles) updates.changedFiles = changedFiles;
              }
              const prUrl = await this.findPrUrl(repo, wtBranch ?? null);
              if (prUrl) updates.prUrl = prUrl;
              if (Object.keys(updates).length > 0) {
                this.taskRepo.updateRun(run, updates);
              }
            } else if (workingDir) {
              let gitInfo: GitInfo = { branch: null, changedFiles: null };
              try {
                gitInfo = await this.gitInfoCollector.collectGitInfo(server, workingDir, wtBaseBranch ?? undefined);
              } catch (err) {
                this.appendLog(run, unitId, 'command', { type: 'git_info_failed', message: err instanceof Error ? err.message : String(err) });
              }
              const updates: TaskRunUpdate = {};
              if (gitInfo.changedFiles) updates.changedFiles = gitInfo.changedFiles;
              const prUrl = await this.findPrUrl(repo, gitInfo.branch);
              if (prUrl) updates.prUrl = prUrl;
              // worktreeBranch, not branch — same reasoning as the worktree
              // branch above, applied to the no-worktree fallback path.
              if (gitInfo.branch) updates.worktreeBranch = gitInfo.branch;
              if (Object.keys(updates).length > 0) {
                this.taskRepo.updateRun(run, updates);
              }
            }
          } catch {}
        })();
      },
    );
  }

  /** `answersQuestion`: the comment answers what the agent asked, so the same run goes on (its count of self-reviews is kept). */
  /** A phase's recorded output, for recovery to look at without taking it from the host. */
  peekPhaseOutput(server: ServerConfig, outputFilePath: string): Promise<string | null> {
    return this.workerWaiter.peekPhaseOutputFile(server, outputFilePath);
  }

  async followUp(unitId: number, taskId: number, comment: string, opts?: FollowUpOptions): Promise<void> {
    const answersMark = opts?.answersQuestion ? this.countAnswersSubmitted(taskId) : 0;
    return this.threadGate.withActive(taskId, () => this.followUpLocked(unitId, taskId, comment, opts, answersMark));
  }

  private countAnswersSubmitted(taskId: number): number {
    return this.logRepo.findByTask(taskId).filter((entry) => {
      if (entry.type !== 'status_change') return false;
      try {
        return (JSON.parse(entry.content) as { status?: unknown }).status === 'answers_submitted';
      } catch {
        return false;
      }
    }).length;
  }

  private followUpLocked(unitId: number, taskId: number, comment: string, opts: FollowUpOptions | undefined, answersMark: number): Promise<void> {
    // An answer must not lose the waiting question if it cannot start, whether it was approved or sent to /answer.
    const attempt: AnswerAttempt | null = opts?.answersQuestion
      ? { run: null, priorStatus: null, pendingQuestions: null, logged: Boolean(opts.answerRecorded), answersMark, started: false, delivered: false, restored: false }
      : null;
    const result = this.followUpLockedAttempt(unitId, taskId, comment, opts, attempt);
    result.catch((err: unknown) => {
      const restoredRun = this.restoreUnsentAnswer(attempt, unitId, err);
      if (restoredRun) failedInRun(err, restoredRun, { recorded: true });
    });
    return result;
  }

  private async followUpLockedAttempt(
    unitId: number,
    taskId: number,
    comment: string,
    opts: FollowUpOptions | undefined,
    attempt: AnswerAttempt | null,
  ): Promise<void> {
    const task = this.taskRepo.findById(taskId);
    if (!task) throw new TaskNotFoundError();
    // Before the run is fixed and anything is written: a run of the new execution system is not touched.
    assertLegacyContinuation(task);
    await this.assertStepsLetWork(taskId);
    // A follow-up continues the run whose worker is there; everything below is written there, whatever starts meanwhile.
    const run: RunRef = opts?.expected ? opts.expected.run : this.taskRepo.continueRun(taskId);
    if (attempt) {
      attempt.run = run;
      attempt.priorStatus = task.status;
      attempt.pendingQuestions = task.pendingQuestions;
      // Written as soon as the run is fixed, before any check below can refuse: the answer text is never lost.
      if (!attempt.logged) {
        this.appendLog(run, unitId, 'user_comment', { text: comment });
        attempt.logged = true;
      }
    }
    if (attempt && this.countAnswersSubmitted(taskId) !== attempt.answersMark) {
      throw new OutdatedStartError(taskId, 'another answer was already submitted');
    }
    if (opts?.expected) this.assertExpectedStart(opts.expected, task);
    const unitForRun = this.unitRepo.findById(unitId);
    if (!unitForRun) throw new Error('Unit not found');
    // A successor waiting for an approval is what the task shows; the earlier worker is not put to work beside it.
    if (!opts?.expected && task.status === 'pending_approval' && this.taskRepo.currentRun(taskId).runId !== run.runId) {
      throw new Error('実行の承認を待っています。承認するか却下してから、続きを指示してください');
    }

    const { serverName, muxWorkspace, unit } = this.resolveExecutionEnv(task, unitId, () => run, {
      preserveStatusOnFailure: Boolean(opts?.expected),
    });

    const serverAtStart = this.serverRepo.findByName(serverName);
    if (!serverAtStart) throw new Error('Server not found');
    // See the matching comment on execute()'s own `server` declaration for
    // why this is explicitly typed `ServerConfig` rather than inferred.
    let server: ServerConfig = serverAtStart;

    // Issue #63: ensure baseBranch is persisted so the gate fingerprint
    // matches the approval screen. Normally execute() already persisted it,
    // but if execute() crashed before persistence this is the safety net.
    const fuProjectServer = this.projectServerRepo.find(task.projectId, serverName);
    const fuProject = this.projectRepo.findById(task.projectId);
    let fuBaseBranch: string | null | undefined;
    if (!resolveBaseBranch(task, fuProjectServer, fuProject)) {
      fuBaseBranch = await resolveAndDetectBaseBranch(
        task, fuProjectServer, fuProject,
        this.transportFactory.getTransport(serverAtStart), fuProjectServer?.workingDirectory || null,
      );
      if (fuBaseBranch) {
        this.taskRepo.update(taskId, { baseBranch: fuBaseBranch });
      }
    }

    // Same gate as execute() (Issue #328). A follow-up can resume a worker
    // just as much as a fresh execute() can — e.g. a description edit on an
    // untrusted task invalidates its approval hash while the task is
    // mid-run, and the next follow-up (including the one the answer-submit
    // endpoint issues) must not resume it unattended. When blocked, the
    // composed `comment` is saved in pending_follow_up_body so approval can
    // re-deliver it (Issue #276). After approval the fingerprint matches so
    // the gate passes through; if state changed since approval it re-blocks
    // and body is re-saved automatically.
    this.enforceExecutionGate(task, unitId, { operation: 'follow_up', run }, fuBaseBranch, comment, opts?.phaseNames);

    // Checked again just before the transition: a change that landed while the base branch was detected must not be overwritten.
    const currentTask = opts?.expected ? this.assertExpectedStart(opts.expected, this.taskRepo.findByRun(run)) : task;
    opts?.transition?.(currentTask, run);
    this.taskRepo.updateStatus(run, 'in_progress');
    if (attempt) attempt.started = true;
    // What a person asks for next is reviewed anew; an answer to the agent's question goes on with what was used up.
    if (!opts?.answersQuestion) this.taskRepo.updateRun(run, { selfReviewCount: 0 });
    opts?.onStarted?.(currentTask, run);

    // ===== Pre-lock phase (Issue #274) =====
    // Wake sleeping primary windows and detect running sessions BEFORE
    // acquiring runExclusiveForTask — wake() internally calls respawn()
    // which also takes the same per-task lock, so calling it inside the
    // lock would deadlock.
    const taskWindows = this.windowRepo.findByTask(taskId);
    const primaryWindow = taskWindows.find((w) => isPrimaryTaskWindow(w));

    let wakeResult: { tmuxTarget: string } | null = null;
    // Track if we found the session running in a different window.
    let runningInWindow: { windowId: number; tmuxTarget: string; kind: MuxDriverKind } | null = null;

    // 1. Duplicate session detection: check regardless of whether a primary
    //    window record exists (Finding 4 — a task can have agentSessionId
    //    but no window row if the row was lost).
    if (task.agentSessionId) {
      const running = await this.primaryWindowWaker.findRunningSession(
        task.id, task.agentSessionId, serverName,
      );
      if (running && (!primaryWindow || running.windowId !== primaryWindow.id)) {
        runningInWindow = running;
      }
    }

    // A host that starts the worker as a program (Windows) never wakes a window to start the worker in it afterwards: a sleeping or lost
    // window is created again below with the worker as its first pane. The plain resume plan is enough here: this only sizes the argv
    // (launchArgv) — and on a win32 host the daemon check of the daemon-aware plan below cannot be asked anyway (a bare `claude` cannot
    // be spawned there), so it would answer unknown and change nothing.
    const startedAsProgram = workerStartsAsProgram(this.transportFactory.hostProfileFor(server));
    if (startedAsProgram) {
      const resumeLaunch = planResumeWorkerLaunch(unit, task.agentSessionId, this.sessionStrategyFactory);
      if (resumeLaunch) launchArgv(resumeLaunch);
    }

    // 2-3. Primary window sleeping/dead detection and wake.
    if (primaryWindow && !runningInWindow && !startedAsProgram) {
      if (primaryWindow.sleeping) {
        wakeResult = await this.primaryWindowWaker.wake(
          primaryWindow.id, serverName, {
            skipAgentLaunch: true, gateAlreadyEnforced: true,
            inLockGate: (fs) => {
              const t = this.taskRepo.findByRun(run);
              if (!t) throw new Error(`Task ${taskId} not found`);
              this.reverifyGateInLock(t, unitId, { operation: 'follow_up', run }, fs, fuBaseBranch, comment, opts?.phaseNames ? JSON.stringify(opts.phaseNames) : null);
            },
          },
        );
      } else {
        const fuCheckDriver = this.resolveDriver(server);
        let alive = false;
        try {
          if (primaryWindow.muxRef) {
            alive = await fuCheckDriver.windowExists(server, primaryWindow.muxRef);
          } else {
            const resolved = await fuCheckDriver.resolveRef(server, primaryWindow.tmuxTarget);
            alive = resolved ? await fuCheckDriver.windowExists(server, resolved) : true;
          }
        } catch {
          alive = true;
        }
        if (!alive) {
          this.windowRepo.update(primaryWindow.id, { sleeping: true });
          wakeResult = await this.primaryWindowWaker.wake(
            primaryWindow.id, serverName, {
              skipAgentLaunch: true, gateAlreadyEnforced: true,
              inLockGate: (fs) => {
                const t = this.taskRepo.findByRun(run);
                if (!t) throw new Error(`Task ${taskId} not found`);
                this.reverifyGateInLock(t, unitId, { operation: 'follow_up', run }, fs, fuBaseBranch, comment, opts?.phaseNames ? JSON.stringify(opts.phaseNames) : null);
              },
            },
          );
        }
      }
    }

    // Ensure tmux session exists. Same throwaway-bootstrap-window reasoning
    // as execute() above — including the same `isolationMaskForServer`
    // masking (via `ensureSessionWithLock`), not a bare `{}` and not
    // `uiTokenEnvForServer` — since the real task window (created just
    // below, if it doesn't already exist) is what actually gets
    // AZITO_TASK_TOKEN.
    //
    // Routed through ensureSessionWithLock (Issue #29 review, 10th pass,
    // Critical finding 1) — same fix as execute() above: the existence
    // check and createSession both now run inside the isolation lock
    // against a freshly re-read `server`, and `server` is reassigned to
    // that fresh row for everything followUp() does afterwards. (This is
    // still logically separate from the per-task rotation lock below —
    // session bootstrap is idempotent/harmless to race against another
    // task's window creation on the same server/session — it is now
    // serialized only against the isolation transition, via the
    // per-server-name mutex, not against runExclusiveForTask.)
    let sessionResult: { created: boolean; server: ServerConfig };
    try {
      sessionResult = await ensureSessionWithLock(this.resolveDriver(server), this.serverIsolationLock, server, muxWorkspace);
    } catch (err) {
      this.failOnServerSnapshotMismatch(err, () => run, unitId);
      throw err;
    }
    server = sessionResult.server;
    if (sessionResult.created) {
      await sleep(500);
    }

    // ===== Lock phase =====
    // Threaded to the working-directory-rejected rollback below (needs the
    // specific generation to revoke — see that branch's comment); stays null
    // when the `windowExists` result is true, since nothing was rotated.
    let windowName: string;
    // The mux the follow-up's window lives in (an existing window keeps its own; a new one is in the default mux).
    let windowKind: MuxDriverKind;
    let windowExists: boolean;
    let tokenId: number | null;
    let createdServer: ServerConfig;
    try {
      // The ENTIRE "read current window state -> decide whether to rotate ->
      // create -> persist" sequence now runs inside runExclusiveForTask, not
      // just the create/persist half (Issue #28 third-party review, TOCTOU
      // finding). Reading `task.tmuxWindow` fresh from the repository INSIDE
      // the lock, and re-checking tmux for it there too, means the decision
      // is always made against the latest state any prior queued rotation
      // for this task (execute()/followUp()/respawn()) actually persisted.
      ({ windowName, windowKind, windowExists, tokenId, server: createdServer } = await runExclusiveForTask(taskId, async () => {
        // From here on this creates windows and tokens, which belong to the run that is current under this lock.
        this.assertNotReplaced(run);
        // Issue #274: if a running session was found in a different window,
        // use that window directly.
        if (runningInWindow) {
          const parts = runningInWindow.tmuxTarget.split(':');
          const runningWindowName = parts[1]?.split('.')[0] || runningInWindow.tmuxTarget;
          return { windowName: runningWindowName, windowKind: runningInWindow.kind, windowExists: true, tokenId: null, server };
        }

        // Issue #274: if we woke a sleeping primary window, re-read the
        // window record to verify it's still ours and alive, then use it.
        if (wakeResult && primaryWindow) {
          const freshWin = this.windowRepo.findById(primaryWindow.id);
          if (freshWin && !freshWin.sleeping) {
            // Verify the woken window actually exists in tmux.
            const wakeDriver = this.resolveDriver(server);
            const wakeRef = windowRefOf(freshWin, windowKindOf(freshWin));
            // A mux that cannot be asked fails the follow-up: reading that as "gone" would open a second window.
            if (await wakeDriver.windowExists(server, wakeRef)) {
              // Issue #274 review: re-verify the execution gate inside the
              // per-task lock — state may have changed between the pre-lock
              // gate (line 1549) and lock acquisition.
              const freshTask = this.taskRepo.findByRun(run);
              if (!freshTask) throw new Error(`Task ${taskId} not found`);
              this.reverifyGateInLock(freshTask, unitId, { operation: 'follow_up', run }, server, fuBaseBranch, comment, opts?.phaseNames ? JSON.stringify(opts.phaseNames) : null);

              const wokenWindowName = wakeRef.window;
              this.taskRepo.updateRun(run, { tmuxWindow: wokenWindowName });
              return { windowName: wokenWindowName, windowKind: wakeRef.kind, windowExists: false, tokenId: null, server };
            }
          }
          // Wake result is stale — fall through to the standard path.
        }

        const currentTask = this.taskRepo.findByRun(run);
        if (!currentTask) throw new Error(`Task ${taskId} not found`);

        // Finding 2: prefer the primary window's tmuxTarget/muxRef over
        // task.tmuxWindow — the task column can lag behind when a window
        // is respawned or renamed independently.
        const freshPrimary = this.windowRepo.findByTask(taskId).find((w) => isPrimaryTaskWindow(w));
        const fuDriver = this.resolveDriver(server);
        const candidateKind = await resolveStoredWindowKind(this.muxDriverRegistry, server, freshPrimary, muxWorkspace, currentTask.tmuxWindow);
        const candidateRef = taskWindowRef(currentTask, freshPrimary, muxWorkspace, candidateKind, { tmuxPrefersPrimary: true })
          ?? { kind: candidateKind, workspace: muxWorkspace, window: taskResourceName(task.id) };
        const candidateWindowName = candidateRef.window;
        let exists = false;
        if (candidateRef.kind === 'misao') {
          // The window id is the identity: ask the daemon about that id. A failure to ask
          // (daemon down) must not read as "absent" — that would open a second window for the same conversation.
          exists = await fuDriver.windowExists(server, candidateRef);
        } else {
          // A listing that fails rejects: it does not say the window is gone.
          const workspaces = await fuDriver.listWorkspaces(server);
          const ws = workspaces.find((w) => w.name === muxWorkspace && (w.kind ?? candidateRef.kind) === candidateRef.kind);
          if (ws) exists = ws.windows.some((w) => w.name === candidateWindowName);
        }
        if (exists) {
          // Sync task.tmuxWindow with the actual window name.
          if (currentTask.tmuxWindow !== candidateWindowName) {
            this.taskRepo.updateRun(run, { tmuxWindow: candidateWindowName });
          }
          return { windowName: candidateWindowName, windowKind: candidateRef.kind, windowExists: true, tokenId: null, server };
        }

        // Window generation point for a follow-up that has no window to
        // resume onto — rotates the task token, same as execute() above. A
        // follow-up onto an ALREADY-existing window (the common case) never
        // reaches this branch at all, matching design v3 §2's "resume onto
        // an existing window never rotates". No old window to kill here
        // (exists is false), so unlike execute() this only needs the
        // create-failure rollback half of the shared operation —
        // createRotatedWindow revokes the freshly-issued generation whether
        // creation throws or resolves with a non-zero exit code (Issue #28
        // third-party review, followUp() rollback-safety finding; see
        // WindowRotation.ts's doc comment). The DB is only updated with
        // `windowName` once creation is confirmed to have actually
        // succeeded.
        // The window starts in the directory the worker runs in, so a host that starts the worker as a program decides both first.
        // A program host is win32, where the daemon check is skipped deliberately (an npm claude is a .cmd shim the CommandSpec
        // cannot spawn) — the plain resume plan is enough here: this only sizes the argv (launchArgv).
        let program: PaneProgram | undefined;
        if (startedAsProgram) {
          const resumeLaunch = planResumeWorkerLaunch(unit, task.agentSessionId, this.sessionStrategyFactory);
          if (resumeLaunch) {
            const dir = await this.resolveFollowUpDirectory(server, task, serverName, unitId, run);
            program = await programFor(resumeLaunch, dir, () => this.transportFactory.getFileOps(server), (spec) => this.transportFactory.getTransport(server).run(spec));
          }
        }
        const created = await createRotatedWindow(this.paneEnvService, this.serverIsolationLock, server, currentTask, 'followup_create_failed', async (freshServer, env) => {
          const fuCreateDriver = this.resolveDriver(freshServer);
          if (startedAsProgram) await this.prepareClaudeLaunchFor(freshServer, unit, run, unitId);
          const { ref: fuRef, result, windowName: displayName } = await fuCreateDriver.openWindow(freshServer, muxWorkspace, taskResourceName(task.id), { extraEnv: env, ...(program ? { program } : {}) });
          return { result, windowName: fuRef.window, ref: fuRef, label: displayName ?? fuRef.window };
        },
          true,
          (fs) => this.reverifyGateInLock(currentTask, unitId, { operation: 'follow_up', run }, fs, fuBaseBranch, comment, opts?.phaseNames ? JSON.stringify(opts.phaseNames) : null),
        );
        this.taskRepo.updateRun(run, { tmuxWindow: created.windowName });

        // Register or update the primary window row.
        const newTmuxTarget = `${muxWorkspace}:${created.windowName}`;
        if (freshPrimary) {
          this.windowRepo.update(freshPrimary.id, {
            tmuxTarget: newTmuxTarget,
            muxRef: created.ref,
            sleeping: false,
            // misao: the label is the display name, never the window id an older row may carry.
            ...(created.ref?.kind === 'misao' ? { label: created.label ?? created.windowName } : {}),
          });
          if (created.ref) await labelRegisteredWindow(this.resolveDriver(created.server), created.server, created.ref, { windowId: freshPrimary.id, taskId });
        } else {
          const followUpWindowId = this.windowRepo.add({
            ownerType: 'task',
            projectId: null,
            taskId,
            serverName,
            tmuxTarget: newTmuxTarget,
            muxRef: created.ref,
            label: created.label ?? created.windowName,
            isPrimary: true,
            windowType: unit.workerType ? 'agent' as const : 'terminal' as const,
            workerType: unit.workerType,
            workerModel: unit.workerModel,
            agentSessionId: task.agentSessionId,
            launchCommand: buildWorkerLaunchCommand(unit.workerType, unit.workerModel, unit.workerExtraArgs, this.dialectOf(created.server)),
            workingDirectory: task.worktreePath || task.workingDirectory || null,
            paneLayout: null,
            sleeping: false,
          });
          if (created.ref) await labelAddedWindowOrRemove(this.resolveDriver(created.server), created.server, created.ref, { windowId: followUpWindowId, taskId }, this.windowRepo);
        }

        if (!created.ref) throw new Error(`Follow-up window for task ${taskId} was created without a ref`);
        return { windowName: created.windowName, windowKind: created.ref.kind, windowExists: false, tokenId: created.tokenId, server: created.server };
      }));
    } catch (err) {
      if (this.failOnServerSnapshotMismatch(err, () => run, unitId)) throw err;
      // Issue #29 Step 3a review, Important finding 2: see the matching
      // comment in execute() above — reverifyGateInLock's errors must not be
      // swallowed into the generic wrap below.
      if (err instanceof ExecutionGateDeniedError || err instanceof ExecutionGatePendingApprovalError) throw err;
      throw new Error(`Failed to create task window: ${err instanceof Error ? err.message : err}`);
    }
    server = createdServer;

    // Moved after the lock phase so that user_comment is logged only when
    // ALL gate checks (outer enforceExecutionGate AND in-lock
    // reverifyGateInLock) have passed. Before this move the log was written
    // between the outer gate and the lock; if reverifyGateInLock blocked
    // (re-saving the body for approval), user_comment was logged once here
    // and a second time on the post-approval re-execution (Issue #276 nit).
    // An answer is logged before its transition clears the question instead.
    if (!opts?.answersQuestion) this.appendLog(run, unitId, 'user_comment', { text: comment });

    const fuMainDriver = this.resolveDriver(server);
    const ref: MuxRef = { kind: windowKind, workspace: muxWorkspace, window: windowName };
    const windowTarget = muxWindowTarget(ref);
    const handle = await fuMainDriver.resolvePane(server, ref, 1);

    if (!windowExists) {
      if (!startedAsProgram) {
        let followUpDir: string | null;
        try {
          followUpDir = await this.resolveFollowUpDirectory(server, task, serverName, unitId, run);
        } catch (err) {
          // This branch only runs when !windowExists just created a fresh window (and rotated the task token, so `tokenId` is non-null
          // here): the window is rolled back with the token generation, scoped to `tokenId` and clearing `tmuxWindow` only when it still
          // names this window (this span runs outside runExclusiveForTask).
          try {
            this.assertNotReplaced(run);
            await rollbackWindowReference(
              this.resolveDriver(server).closeWindow(server, ref),
              this.paneEnvService,
              tokenId!,
              'followup_working_directory_rejected_rollback',
              () => this.taskRepo.clearTmuxWindowIfMatches(run, windowName),
              () => {},
            );
          } catch {}
          throw err;
        }

        if (followUpDir) {
          try {
            await this.resolveDriver(server).sendKeysToHandle(server, handle, [await changeDirectoryLine(() => this.transportFactory.getFileOps(server), this.dialectOf(server), followUpDir), 'Enter']);
            await sleep(500);
          } catch (err) {
            this.appendLog(run, unitId, 'command', { type: 'cd_failed', directory: followUpDir, reason: err instanceof Error ? err.message : String(err) });
          }
        }
      }

      // Issue #639: daemon-aware — a conversation the Claude Code daemon holds is reopened with `claude attach <id>`
      // (a `--resume` of it is refused and would leave the fresh window back at a shell), everything else as before.
      // The check runs with the primary window's recorded CLAUDE_CONFIG_DIR when there is one: the recorded dir is
      // where the conversation lives, explicit or not (for a `claudeConfigDirExplicit === false` window it IS the
      // pane-side default the withoutEnv launch line runs under), and the env override also keeps the check from
      // inheriting the hub's own CLAUDE_CONFIG_DIR.
      const followUpPrimaryWin = this.windowRepo.findByTask(taskId).find((w) => w.isPrimary);
      const effectiveFollowUpPlan: ResumeWorkerLaunchPlan | null = await planResumeWorkerLaunchDaemonAware(unit, task.agentSessionId, this.sessionStrategyFactory, this.daemonSessionChecker, server, followUpPrimaryWin?.claudeConfigDir ?? null);
      if (effectiveFollowUpPlan?.daemonCheckUnknownReason) this.appendLog(run, unitId, 'command', { type: 'daemon_check_unavailable', reason: effectiveFollowUpPlan.daemonCheckUnknownReason });
      const effectiveFollowUpLaunch = effectiveFollowUpPlan?.launch ?? null;
      if (effectiveFollowUpLaunch) {
        const runtime = this.runtimeRegistry.get(unit.workerRuntime);
        const primaryWin = followUpPrimaryWin;
        const followUpWindowType = primaryWin?.windowType ?? 'terminal';
        if (shouldSupervise(server.type, followUpWindowType, ref.kind)) {
          this.supervisorRegistry.clearExitMarker(server.name, windowTarget);
        }
        if (!startedAsProgram) await this.prepareClaudeLaunchFor(server, unit, run, unitId);
        this.assertNotReplaced(run);
        try {
          const actualCommand = await runtime.resume({
            server, handle, driver: fuMainDriver, supervisorTarget: windowTarget, run, unitId,
            windowKind: ref.kind,
            windowId: primaryWin?.id,
            windowType: followUpWindowType,
            workerExecutionMode: unit.workerExecutionMode,
            effectiveLaunchCommand: renderLaunchLine({ ...effectiveFollowUpLaunch, env: undefined }, this.dialectOf(server)),
            asksShellFirst: effectiveFollowUpLaunch.noDaemonIfSupported === true,
            childEnv: effectiveFollowUpLaunch.env,
            dialect: this.dialectOf(server),
            agentKind: tuiAgentKindOfWorkerType(unit.workerType),
            startedAsProgram,
          });
          this.appendLog(run, unitId, 'command', { type: 'worker_launch', command: actualCommand });
        } catch (launchErr) {
          // No clean-up by window name: the name is the task's, and the window under it is now the later run's.
          if (launchErr instanceof RunReplacedError) throw launchErr;
          const notReady = workerNotReadyReason(launchErr);
          this.appendLog(run, unitId, 'command', { type: 'worker_launch_failed', message: (launchErr as Error).message, ...(notReady ? { reason: notReady } : {}) });
          // Announced as a status_change like the first run's: the notification of a failed task follows that entry, and the caller of a
          // follow-up (answer, plan approval) only turns the thrown error into its own failure. An answer goes back to waiting instead.
          if (!attempt) {
            if (notReady) this.logWorkerNotReady(run, unitId, launchErr);
            if (!this.wasTakenAway(run)) this.taskRepo.updateStatus(run, 'failed');
          }
          if (tokenId) {
            try {
              await rollbackWindowReference(
                fuMainDriver.closeWindow(server, ref),
                this.paneEnvService, tokenId,
                'followup_worker_launch_failed_rollback',
                () => this.taskRepo.clearTmuxWindowIfMatches(run, windowName),
                () => {},
              );
            } catch (rollbackErr) {
              this.appendLog(run, unitId, 'command', { type: 'followup_rollback_failed', message: (rollbackErr as Error).message });
            }
          }
          throw new Error(`Follow-up worker launch failed: ${(launchErr as Error).message}`);
        }
      }
    }

    const abortController = new AbortController();
    this.appendLog(run, unitId, 'status_change', { status: 'follow_up_started', comment });

    const runFollowUp = async () => {
      // Generate unique markers for follow-up
      // crypto.randomBytes (not Math.random) — the nonce is also embedded in
      // turnToken (design v3 §8), which /api/agent-signals now accepts as a
      // standalone credential, so it must not be predictable.
      const nonce = randomBytes(16).toString('hex');
      const doneMarker = `AZITO_DONE_${taskId}_${nonce}`;
      const questionsMarker = `AZITO_QUESTIONS_${taskId}_${nonce}`;
      const testFailedMarker = `AZITO_TEST_FAILED_${taskId}_${nonce}`;
      const tempServer = await this.transportFactory.taskTempServer(server);
      const outputFilePath = this.taskTempFiles.outputFile(tempServer, taskId, nonce);
      const httpSignalMode = usesHttpSignalPath(unit.workerExecutionMode);

      // Resolved (and the harness checked) BEFORE any stream is opened: a throw here has nothing to release.
      const envelopeHost = await resolveEnvelopeHost(this.transportFactory, server, this.harnessPrefix);

      // Start pipe-pane BEFORE sending to capture all output — this capture runs
      // in BOTH execution modes (see PhaseLoopRunner.stateMachineLoop's identical note).
      const followUpStream = this.workerWaiter.startPaneStream(server, tempServer, handle, run, unitId);
      if (!followUpStream) return;

      const followUpProject = this.projectRepo.findById(task.projectId);
      const followUpProjectServer = followUpProject ? this.projectServerRepo.find(task.projectId, serverName) : null;
      const followUpCurrentTask = this.taskRepo.findByRun(run);
      const followUpVars = {
        task: {
          title: task.title,
          description: task.description || '',
          plan: followUpCurrentTask?.planMarkdown || '',
          targetBranch: followUpCurrentTask?.targetBranch
            ? `- PR target branch: ${followUpCurrentTask.targetBranch} (if this branch does not exist, create it from ${followUpCurrentTask.baseBranch || followUpProject?.defaultBranch || 'main'} before creating the PR)`
            : '',
          pushTaskDescription: followUpCurrentTask?.skipPr
            ? 'Push the implementation. Do NOT create a new Pull Request.\nOnly commit and push the changes. If a PR already exists for this branch, update its title and body to reflect the changes.'
            : 'Push the implementation and create a Pull Request.',
          pushRules: followUpCurrentTask?.skipPr
            ? ''
            : '- PR title should concisely describe the task\n- PR body should include a summary of changes and test results',
          pushOutput: followUpCurrentTask?.skipPr
            ? 'Report the branch name that was pushed.'
            : 'Report the PR URL.',
        },
        project: {
          sidekickPrompt: [followUpProject?.sidekickPrompt, unit.systemPrompt].filter(Boolean).join('\n\n'),
          defaultBranch: followUpCurrentTask?.baseBranch || followUpProject?.defaultBranch || 'main',
        },
        projectServer: {
          workingDirectory: followUpCurrentTask?.workingDirectory || followUpProjectServer?.workingDirectory || '.',
          branch: followUpProjectServer?.branch || '',
        },
        selfReview: {
          attempt: '1',
          maxAttempts: String(task.selfReviewMaxAttempts ?? unit.selfReviewMaxAttempts),
        },
      };
      const expandedComment = expandTemplate(comment, followUpVars, true);

      // Start signal stream for completion detection: a tmux pipe-pane signal
      // file, or (http-signal mode) an in-process AgentTurn subscription — same
      // branch as PhaseLoopRunner.stateMachineLoop (Issue: AZITO監視強化 Phase 1).
      // follow-up has no fixed TaskPhase of its own; both branches cover this
      // via `phase: null`/`'follow_up'` (see executionEnvelope.ts).
      const runtime = this.runtimeRegistry.get(unit.workerRuntime);
      let envelopeResult: ReturnType<typeof runtime.buildFollowUpEnvelope>;
      try {
        envelopeResult = runtime.buildFollowUpEnvelope({
          nonce, run, unitId, workerExecutionMode: unit.workerExecutionMode,
          server, host: envelopeHost, tempServer, handle, supervisorTarget: windowTarget, prompt: expandedComment, outputFilePath,
          doneMarker, questionsMarker, testFailedMarker,
        });
      } catch (err) {
        // Nothing owns the output stream yet (the waiter takes it later): release it before the failure propagates.
        followUpStream.stop();
        throw err;
      }
      const followUpSignalStream = envelopeResult.signalStream;
      const commentWithMarkers = envelopeResult.markerizedPrompt;
      let httpSignalTurn = envelopeResult.httpSignalTurn;

      this.appendLog(run, unitId, 'command', {
        type: 'follow_up_prompt', text: commentWithMarkers, doneMarker, questionsMarker, outputFilePath,
        ...(httpSignalMode ? {} : { signalFilePath: followUpSignalStream.getFilePath() }),
      });

      // For non-LLM modes: send the comment with marker instructions to the worker
      // (supervisor PTY when supervised+connected, tmux send-keys otherwise —
      // see WorkerInputService)
      const streamFailure = this.workerWaiter.streamFailure(followUpStream) ?? this.workerWaiter.streamFailure(followUpSignalStream);
      if (streamFailure) {
        followUpStream.stop();
        followUpSignalStream.stop();
        if (this.restoreUnsentAnswer(attempt, unitId, new Error(streamFailure.message))) return;
        this.appendLog(run, unitId, 'status_change', { status: 'error', message: streamFailure.message });
        if (!this.wasTakenAway(run)) this.taskRepo.updateStatus(run, 'failed');
        return;
      }
      try {
        await runtime.sendPrompt({ server, handle, driver: fuMainDriver, supervisorTarget: windowTarget, run, unitId, agentKind: tuiAgentKindOfWorkerType(unit.workerType) }, commentWithMarkers);
        if (attempt) attempt.delivered = true;
      } catch (err: unknown) {
        followUpStream.stop();
        followUpSignalStream.stop();
        // Only a prompt that certainly was not submitted goes back to waiting; once Enter was tried it may be with the worker.
        if (workerPromptSubmissionOf(err) === 'no' && this.restoreUnsentAnswer(attempt, unitId, err)) return;
        const notReady = workerNotReadyReason(err);
        this.appendLog(run, unitId, 'status_change', {
          status: notReady ? 'worker_not_ready' : 'send_error',
          ...(notReady ? { reason: notReady } : {}),
          message: (err as Error).message,
        });
        if (!this.wasTakenAway(run)) this.taskRepo.updateStatus(run, 'failed');
        return;
      }

      const waitResult = await this.workerWaiter.waitForWorker(server, handle, run, unitId, abortController.signal, followUpStream, doneMarker, followUpSignalStream, undefined, windowTarget);
      const output = waitResult.output;
      let classification = waitResult.classification;
      let httpSignalFinalTurn = httpSignalTurn;
      if (httpSignalMode && httpSignalTurn) {
        const finalized = await this.httpSignalCoordinator.finalize(httpSignalTurn.id, classification, abortController.signal.aborted);
        classification = finalized.classification;
        httpSignalFinalTurn = finalized.turn;
      }

      if (classification.status === 'question') {
        this.appendLog(run, unitId, 'output', output);
        this.taskRepo.updateRun(run, { pendingQuestions: JSON.stringify(classification.questions || []) });
        this.appendLog(run, unitId, 'status_change', { status: 'waiting_for_human', question: output });
        this.taskRepo.updateStatus(run, 'waiting_input');
        return;
      }

      if (classification.status === 'stopped' && !abortController.signal.aborted) {
        this.appendLog(run, unitId, 'output', output);
        this.appendLog(run, unitId, 'status_change', { status: 'error', message: classification.reason ?? 'Agent stopped unexpectedly during follow-up' });
        this.taskRepo.updateStatus(run, 'failed');
        return;
      }

      // Handle phase_complete during planning: extract plan and go to phase_review
      // Use task.currentPhase (original at followUp entry) for phase resolution, not DB status
      // (DB was updated to in_progress at entry, losing the original phase context)
      const origCurrentPhase = task.currentPhase;
      if (classification.status === 'phase_complete') {
        const followUpPhaseOutput = httpSignalMode && httpSignalFinalTurn
          ? this.httpSignalCoordinator.readOutput(httpSignalFinalTurn.id) ?? await this.workerWaiter.readPhaseOutputFile(server, outputFilePath)
          : await this.workerWaiter.readPhaseOutputFile(server, outputFilePath);
        if (followUpPhaseOutput !== null) {
          this.appendLog(run, unitId, 'command', { type: 'phase_output_read', length: followUpPhaseOutput.length });
        } else {
          this.appendLog(run, unitId, 'command', { type: 'phase_output_missing' });
        }
        this.appendLog(run, unitId, 'output', followUpPhaseOutput !== null ? followUpPhaseOutput : output);

        const currentTask = this.taskRepo.findByRun(run);
        const ut = origCurrentPhase ? this.unitTypeLoader.get(unit.unitType) : null;
        const followUpPhaseDef = ut?.phases.find((p) => p.name === origCurrentPhase);
        if (followUpPhaseDef?.planApproval) {
          const planMarkdown = followUpPhaseOutput !== null
            ? followUpPhaseOutput
            : await this.workerWaiter.extractPlanWithFallback(server, handle, output);
          if (planMarkdown) {
            this.taskRepo.updateRun(run, { planMarkdown });
          }
          if (currentTask?.requirePlanApproval) {
            this.appendLog(run, unitId, 'status_change', { status: 'phase_review', planOutput: followUpPhaseOutput !== null ? followUpPhaseOutput : output });
            this.taskRepo.updateStatus(run, 'phase_review');
            return;
          }
        }
      } else {
        this.appendLog(run, unitId, 'output', output);
      }

      // Resume the phase flow after follow-up when the original currentPhase maps to a known phase.
      if (origCurrentPhase) {
        const ut = this.unitTypeLoader.get(unit.unitType);
        const phaseNames = ut ? ut.phases.map((p) => p.name) : [];
        if (phaseNames.includes(origCurrentPhase)) {
          const effectiveSelfReviewMax = task.selfReviewMaxAttempts ?? unit.selfReviewMaxAttempts;
          // Issue #87 review follow-up, Important finding 2: must apply the
          // SAME "recorded distribution repository is authoritative, fail
          // closed if it no longer resolves" rule resumeStateMachine() does
          // — this follow-up continuation resumes the exact same
          // already-distributed working directory a plan-approval wait or a
          // startup recovery would resume via resumeStateMachine(), so it
          // cannot re-resolve from `followUpProject`/`followUpProjectServer`'s
          // CURRENT configuration either. See
          // `resolveRecordedDistributionRepositoryEntry`'s doc comment.
          const followUpResolution = resolveRecordedDistributionRepositoryEntry(task.distributionRepositoryId, server, followUpProjectServer, followUpProject);
          if (!followUpResolution.ok) {
            this.appendLog(run, unitId, 'status_change', {
              status: 'error',
              message: `This task's recorded distribution repository (id ${followUpResolution.recordedRepositoryId}) no longer exists — refusing to resume with a different repository`,
            });
            this.taskRepo.updateStatus(run, 'failed');
            return;
          }
          const followUpDistributionRepoEntry = followUpResolution.entry;
          // Issue #87 review (forge/87-mirror follow-up), Important finding
          // 2 (third round): a recorded `task.distributionRepositoryId` is
          // itself proof this task was distributed, regardless of what the
          // CURRENT `followUpProjectServer` configuration now says — see
          // `isDistributionRequiredForContinuation`'s doc comment. Computed
          // against the SAME `followUpProjectServer` snapshot used to
          // resolve `followUpResolution` above, so PhaseLoopRunner's
          // fail-closed pushing-probe check agrees with what this follow-up
          // continuation actually resolved — see
          // `PhaseLoopRunner.stateMachineLoop`'s `distributionRequired`
          // parameter doc comment.
          const followUpDistributionRequired = isDistributionRequiredForContinuation(task.distributionRepositoryId, server, followUpProjectServer);
          await this.phaseLoopRunner.stateMachineLoop({ ...unit, selfReviewMaxAttempts: effectiveSelfReviewMax }, serverName, { ...task, currentPhase: origCurrentPhase, run }, server, handle, fuMainDriver, abortController.signal, windowTarget, followUpDistributionRepoEntry, followUpDistributionRequired);
          return;
        }
      }

      this.taskRepo.updateStatus(run, 'review');
    };

    this.followLoop(
      unitId,
      { taskId, runId: run.runId, abortController, handle, muxRef: ref, serverName },
      runFollowUp,
      (err) => {
        if (this.restoreUnsentAnswer(attempt, unitId, err)) return;
        this.appendLog(run, unitId, 'status_change', { status: 'error', message: err.message });
        if (!this.wasTakenAway(run)) this.taskRepo.updateStatus(run, 'failed');
      },
    );
  }

  /** Goes on with `run`, which the caller fixed when it decided to resume: never with whatever run is newest by now. */
  /** A replaced run is not resumed, and one loop per task runs: a second would drive the same pane twice. */
  private cannotResume(run: RunRef): boolean {
    const running = this.hasRunningExecution(run.taskId);
    const replaced = this.taskRepo.isReplaced(run);
    if (replaced || running) console.warn(`[execute-task] run ${run.runId} of task ${run.taskId} is not resumed: ${replaced ? 'it was replaced' : 'the task is already running'}`);
    return replaced || running;
  }

  async resumeStateMachine(unitId: number, run: RunRef, opts?: StartCallbacks): Promise<void> {
    return this.threadGate.withActive(run.taskId, () => this.resumeStateMachineLocked(unitId, run, opts));
  }

  private async resumeStateMachineLocked(unitId: number, run: RunRef, opts?: StartCallbacks): Promise<void> {
    const { taskId } = run;
    // Looked at under the lock: another start may have taken the task while this one waited.
    if (opts?.expected) {
      this.assertExpectedStart(opts.expected, this.taskRepo.findByRun(run));
      if (this.hasRunningExecution(taskId)) {
        throw new OutdatedStartError(taskId, 'the task is already running');
      }
    } else if (this.cannotResume(run)) return;
    const unitForRun = this.unitRepo.findById(unitId);
    if (!unitForRun) throw new Error('Unit not found');

    const taskAtStart = this.taskRepo.findByRun(run);
    if (!taskAtStart) throw new TaskNotFoundError();
    assertLegacyContinuation(taskAtStart);
    await this.assertStepsLetWork(run.taskId);

    const { serverName, muxWorkspace, unit } = this.resolveExecutionEnv(taskAtStart, unitId, () => run, {
      preserveStatusOnFailure: Boolean(opts?.expected),
    });

    const server = this.serverRepo.findByName(serverName);
    if (!server) throw new Error('Server not found');

    // Issue #63: same baseBranch detection safety net as followUp().
    const rsmProjectServer = this.projectServerRepo.find(taskAtStart.projectId, serverName);
    const rsmProject = this.projectRepo.findById(taskAtStart.projectId);
    let rsmBaseBranch: string | null | undefined;
    if (!resolveBaseBranch(taskAtStart, rsmProjectServer, rsmProject)) {
      rsmBaseBranch = await resolveAndDetectBaseBranch(
        taskAtStart, rsmProjectServer, rsmProject,
        this.transportFactory.getTransport(server), rsmProjectServer?.workingDirectory || null,
      );
      if (rsmBaseBranch) {
        this.taskRepo.update(taskId, { baseBranch: rsmBaseBranch });
      }
    }

    // Same gate as execute()/followUp() (Issue #328). Reached from
    // approve-plan's "resume from implementing" flow and from startup
    // recovery (RecoverStuckTasksUseCase) — both resume a worker that may
    // have gone stale for an untrusted task (description edited since the
    // approval this run started under).
    this.enforceExecutionGate(taskAtStart, unitId, { operation: opts?.expected ? 'resume_await_plan_review' : 'resume', run }, rsmBaseBranch);

    if (opts?.expected) {
      // Checked again just before the transition: a rejection that landed while the base branch was detected must not be overwritten.
      const current = this.assertExpectedStart(opts.expected, this.taskRepo.findByRun(run));
      opts.transition?.(current, run);
      opts.onStarted?.(current, run);
    }

    // Read after the transition: it may have changed the status, currentPhase or plan.
    const task = this.taskRepo.findByRun(run);
    if (!task) throw new TaskNotFoundError();

    // Validate currentPhase against unitType phases
    if (task.currentPhase) {
      const ut = this.unitTypeLoader.getOrThrow(unit.unitType);
      const phaseNames = ut.phases.map((p) => p.name);
      if (!phaseNames.includes(task.currentPhase)) {
        this.appendLog(run, unitId, 'status_change', { status: 'error', message: `currentPhase "${task.currentPhase}" not found in unitType "${unit.unitType}"` });
        this.taskRepo.updateStatus(run, 'failed');
        throw new Error(`currentPhase "${task.currentPhase}" not found in unitType "${unit.unitType}"`);
      }
    }

    // Wake a sleeping primary window before the lock (Issue #276). Provide
    // an inLockGate that re-verifies the gate with 'resume' operation under
    // the server isolation lock, so approval is not asked for again but
    // state changes since the outer gate are caught.
    const rsmTaskWindows = this.windowRepo.findByTask(taskId);
    const rsmPrimaryWindow = rsmTaskWindows.find((w) => isPrimaryTaskWindow(w));
    if (rsmPrimaryWindow?.sleeping) {
      await this.primaryWindowWaker.wake(rsmPrimaryWindow.id, serverName, {
        gateAlreadyEnforced: true,
        inLockGate: (fs) => {
          const t = this.taskRepo.findByRun(run);
          if (!t) throw new Error(`Task ${taskId} not found`);
          this.reverifyGateInLock(t, unitId, { operation: 'resume', run }, fs, rsmBaseBranch);
        },
      });
    }

    // Use the primary window from windowRepo instead of task.tmuxWindow —
    // the task column can lag behind when a window is respawned or renamed
    // independently (Issue #276). Re-read after potential wake above.
    const taskWindows = this.windowRepo.findByTask(taskId);
    const primaryWindow = taskWindows.find((w) => isPrimaryTaskWindow(w));
    let windowName: string;
    if (primaryWindow) {
      const resolved = primaryWindow.muxRef?.window || primaryWindow.tmuxTarget.split(':')[1]?.split('.')[0];
      if (!resolved) throw new Error(`Cannot resolve window name for primary window ${primaryWindow.id} (task ${taskId})`);
      windowName = resolved;
    } else {
      windowName = task.tmuxWindow || taskResourceName(task.id);
    }
    const resumeDriver = this.resolveDriver(server);
    const ref: MuxRef = { kind: await resolveStoredWindowKind(this.muxDriverRegistry, server, primaryWindow, muxWorkspace, windowName), workspace: muxWorkspace, window: windowName };
    const windowTarget = muxWindowTarget(ref);
    const handle = await resumeDriver.resolvePane(server, ref, 1);

    // Again: everything above awaited, and a run may have started or a loop registered meanwhile.
    if (this.cannotResume(run)) return;
    const abortController = new AbortController();

    const effectiveSelfReviewMax = task.selfReviewMaxAttempts ?? unit.selfReviewMaxAttempts;

    // Issue #87 review follow-up, Important finding 1: a resumed run must
    // NEVER re-resolve the distribution target from the project/project-
    // server's CURRENT configuration — the task's working directory already
    // holds code from whichever repository distribution actually pulled it
    // from at execute() time (or restore() time), and that can differ from
    // `projectServer.distributionRepositoryId` by the time a plan-approval
    // wait, or a startup recovery, gets around to calling resumeStateMachine
    // (an operator can repoint the project server's distribution target at
    // repository B while a task's worktree still holds repository A's code
    // mid-run). See `Task.distributionRepositoryId`'s doc comment.
    const resumeProject = this.projectRepo.findById(task.projectId);
    const resumeProjectServer = resumeProject ? this.projectServerRepo.find(task.projectId, serverName) : null;
    // Shared with followUp()'s state-machine continuation and
    // isPushCompleted() (Issue #87 review follow-up, Important findings 2 &
    // 3) — see `resolveRecordedDistributionRepositoryEntry`'s doc comment
    // for the full "recorded value is authoritative, fail closed if it no
    // longer resolves" rule.
    const resumeResolution = resolveRecordedDistributionRepositoryEntry(task.distributionRepositoryId, server, resumeProjectServer, resumeProject);
    if (!resumeResolution.ok) {
      this.appendLog(run, unitId, 'status_change', {
        status: 'error',
        message: `This task's recorded distribution repository (id ${resumeResolution.recordedRepositoryId}) no longer exists — refusing to resume with a different repository`,
      });
      this.taskRepo.updateStatus(run, 'failed');
      return;
    }
    const resumeDistributionRepoEntry: ProjectRepositoryEntry | null = resumeResolution.entry;
    // Issue #87 review (forge/87-mirror follow-up), Important finding 2
    // (third round): a recorded `task.distributionRepositoryId` is itself
    // proof this task was distributed, regardless of what the CURRENT
    // `resumeProjectServer` configuration now says — see
    // `isDistributionRequiredForContinuation`'s doc comment. Computed
    // against the SAME `resumeProjectServer` snapshot used to resolve
    // `resumeResolution` above, so PhaseLoopRunner's fail-closed
    // pushing-probe check agrees with what this resume actually resolved —
    // see `PhaseLoopRunner.stateMachineLoop`'s `distributionRequired`
    // parameter doc comment.
    const resumeDistributionRequired = isDistributionRequiredForContinuation(task.distributionRepositoryId, server, resumeProjectServer);

    this.followLoop(
      unitId,
      { taskId, runId: run.runId, abortController, handle, muxRef: ref, serverName },
      () => this.phaseLoopRunner.stateMachineLoop(
        { ...unit, selfReviewMaxAttempts: effectiveSelfReviewMax },
        serverName,
        { ...task, run },
        server,
        handle,
        resumeDriver,
        abortController.signal,
        windowTarget,
        resumeDistributionRepoEntry,
        resumeDistributionRequired,
      ),
      (err) => {
        this.appendLog(run, unitId, 'status_change', { status: 'error', message: err.message });
        this.taskRepo.updateStatus(run, 'failed');
      },
    );
  }

  stop(unitId: number, taskId?: number): boolean {
    const executions = [
      ...(this.runningExecutions.get(unitId) ?? []),
      ...[...this.startingExecutions].filter(([, start]) => start.unitId === unitId).map(([id, start]) => ({ taskId: id, ...start })),
    ].filter((execution) => taskId === undefined || execution.taskId === taskId);
    for (const execution of executions) execution.abortController.abort();
    return executions.length > 0;
  }

  stopByTaskId(taskId: number): boolean {
    const executions = [...this.runningExecutions.values()].flat().filter((execution) => execution.taskId === taskId);
    const starting = this.startingExecutions.get(taskId);
    for (const execution of starting ? [...executions, starting] : executions) execution.abortController.abort();
    return executions.length > 0 || starting !== undefined;
  }

  /** Backing data for GET /api/operations (running execution runs), keyed by unitId. */
  getRunning(): Record<number, Array<{ taskId: number; target: string; serverName: string }>> {
    const result: Record<number, Array<{ taskId: number; target: string; serverName: string }>> = {};
    for (const [id, executions] of this.runningExecutions) {
      result[id] = executions.map((e) => ({ taskId: e.taskId, target: muxWindowTarget(e.muxRef), serverName: e.serverName }));
    }
    return result;
  }

  async isPushCompleted(run: RunRef): Promise<boolean> {
    const task = this.taskRepo.findByRun(run);
    if (!task) return false;
    const project = this.projectRepo.findById(task.projectId);
    // Same Unit resolution as resolveExecutionEnv (task.unitId ?? project.defaultUnitId):
    // a task governed only by the project default Unit is still a real execution.
    const resolvedUnitId = resolveUnitId(task, project);
    if (resolvedUnitId === null) return false;
    const resolvedServerName = resolveTaskServerName(task, this.projectServerRepo);
    if (!resolvedServerName) return false;
    const server = this.serverRepo.findByName(resolvedServerName);
    if (!server) return false;
    const ps = project ? this.projectServerRepo.find(task.projectId, resolvedServerName) : null;
    const workingDir = task.workingDirectory || ps?.workingDirectory;
    if (!workingDir) return false;
    const branch = task.worktreeBranch || task.branch || '';
    if (!branch) return false;
    // Issue #87 review follow-up, Important finding 3: must use the task's
    // RECORDED distribution repository when one exists (same rule
    // resumeStateMachine()/followUp() apply), not re-resolve from `ps`/
    // `project`'s current configuration — a working tree distributed from
    // repository A must never have its push/PR verified against repository
    // B just because the project server's config changed while the task was
    // pushing. Fails closed (never calls PR creation/verification) when the
    // recorded value no longer resolves. A task with no recorded value
    // (predates this column, or never went through distribution) falls back
    // to `resolveExecutionRepositoryEntry`'s live resolution unchanged. See
    // `resolveRecordedDistributionRepositoryEntry`'s doc comment.
    const repoResolution = resolveRecordedDistributionRepositoryEntry(task.distributionRepositoryId, server, ps, project);
    if (!repoResolution.ok) return false;
    const repoEntry2 = repoResolution.entry;
    const repo = repoEntry2 ? this.projectRepo.findRepositoryById(repoEntry2.id) : null;
    // Issue #87 review finding (Important), shared with PhaseLoopRunner's
    // pushing-phase probe via `isDistributionRequiredButRepositoryUnresolved`
    // (see its doc comment for the full fail-closed rationale) — must fail
    // fast here too, never fall through into `PushVerifier`'s
    // no-repo-info-registered fallback. Uses `isDistributionRequiredForContinuation`
    // (Issue #87 review, forge/87-mirror follow-up, Important finding 2,
    // third round) so a recorded `task.distributionRepositoryId` alone still
    // forces this closed even if the CURRENT `ps` configuration no longer
    // calls for distribution. Computed against the SAME `ps` snapshot used
    // to resolve `repoResolution` above so this check can never disagree
    // with what this call actually resolved.
    if (isDistributionRequiredButRepositoryUnresolved(isDistributionRequiredForContinuation(task.distributionRepositoryId, server, ps), repo)) return false;
    if (!task.skipPr) {
      await this.pullRequestCreator.ensureCreated(run, resolvedUnitId, repo, branch, {
        title: task.title,
        description: task.description,
        targetBranch: task.targetBranch,
      });
    }
    return this.pushVerifier.verifyPushCompleted(server, workingDir, branch, task.skipPr, repo);
  }
}
