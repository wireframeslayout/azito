import fs from 'fs';
import path from 'path';
import type { ITaskRepository, Task } from '../Task';
import type { TaskStatus } from '../TaskStatus';
import type { RunRef } from '../../runs/Run';

/** A stuck task with the run it is being recovered for, fixed when the recovery begins. */
type StuckTask = Task & { run: RunRef };
import type { IUnitRepository, Unit } from '../../units/Unit';
import { appendLogAndEmit } from '../execution/AppendLog';
import { usesHttpSignalPath } from '../../units/Unit';
import type { IExecutionLogRepository } from '../ExecutionLog';
import type { IServerRepository, ServerConfig } from '../../servers/Server';
import type { IProjectRepository } from '../../projects/Project';
import type { IProjectServerRepository } from '../../projects/ProjectServer';
import type { IMuxClient } from '../../tmux/IMuxClient';
import type { MuxDriverRegistry } from '../../tmux/MuxDriverRegistry';
import { MuxDriverUnavailableError } from '../../tmux/MuxCapabilityError';
import type { ExecuteTaskUseCase } from '../execution/ExecuteTaskUseCase';
import type { SqliteAgentTurnRepository } from '../turns/SqliteAgentTurnRepository';
import type { AgentTurn } from '../turns/AgentTurn';
import { extractPhaseSummary } from '../extractPhaseSummary';
import { resolveTaskServerName, resolveMuxWorkspace, resolveUnitId } from '../execution/TaskExecutionEnv';
import type { UnitTypeLoader } from '../../sidekicks/UnitTypeLoader';
import type { UnitType, UnitTypePhase } from '../../sidekicks/UnitType';
import type { MuxDriverKind, PaneHandle } from '@azito/shared';
import { isPrimaryTaskWindow, type IWindowRepository } from '../../windows/Window';
import { muxWindowTarget } from '../../tmux/muxWindowTarget';
import { taskWindowRef } from '../../tmux/windowIdentity';
import { taskResourceName } from '../../../shared/resourceNames';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import { recordedSignalFilePath, recordedTempFilePathsOnHost } from '../recordedTempFiles';
import { interruptedPlanMessage, lastPhasePrompt, readPlanRound, type InterruptedOutcome, type OpenInstruction, type PlanRound, type PromptRecord } from './planRound';
import { AmbiguousWindowKindError, resolveStoredWindowKind } from '../../tmux/storedWindowKind';

export interface RecoveryLogger {
  info(msg: string, ...args: unknown[]): void;
  warn(msg: string, ...args: unknown[]): void;
}

const RECOVERABLE_STATUSES: TaskStatus[] = ['running', 'in_progress'];
const MAX_CONCURRENT = 3;
const ORPHAN_GRACE_MS = 5 * 60_000;

type RunningExecutions = Record<number, Array<{ taskId: number }>>;

function collectRunningTaskIds(running: RunningExecutions): Set<number> {
  return new Set(Object.values(running).flat().map((e) => e.taskId));
}

/** The daemon is not usable right now but the connection keeps retrying: the work waits for it instead of failing. */
function isWaitingForDaemon(err: unknown): boolean {
  return err instanceof MuxDriverUnavailableError && (err.reason === 'daemon_unreachable' || err.reason === 'app_control_blocked' || err.reason === 'protocol_incompatible');
}

export class RecoverStuckTasksUseCase {
  constructor(
    private taskRepo: ITaskRepository,
    private unitRepo: IUnitRepository,
    private serverRepo: IServerRepository,
    private projectRepo: IProjectRepository,
    private projectServerRepo: IProjectServerRepository,
    private logRepo: IExecutionLogRepository,
    private muxDriverRegistry: MuxDriverRegistry,
    private executeTaskUseCase: ExecuteTaskUseCase,
    private turnRepo: SqliteAgentTurnRepository,
    private logger: RecoveryLogger,
    private unitTypeLoader: UnitTypeLoader,
    private windowRepo: IWindowRepository,
    private taskTempFiles: TaskTempFiles,
  ) {}

  private isRunning = false;
  /** Tasks left undone because their mux daemon was unreachable; removed once handled or settled otherwise. */
  private readonly pendingForDaemon = new Set<number>();

  async run(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      await this.doRun();
    } finally {
      this.isRunning = false;
    }
  }

  async runPeriodic(running: RunningExecutions): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      this.failOrphanedTasks(running);
    } finally {
      this.isRunning = false;
    }
  }

  private pinRun(task: Task): StuckTask {
    return { ...task, run: this.taskRepo.currentRun(task.id) };
  }

  /** A run of the new execution system is not looked at or touched by this recovery. */
  private legacyOnly(tasks: Task[]): Task[] {
    return tasks.filter((task) => task.runEngine === 'legacy');
  }

  private findLegacyByStatus(status: TaskStatus): Task[] {
    return this.legacyOnly(this.taskRepo.findByStatus(status));
  }

  private failOrphanedTasks(running: RunningExecutions): void {
    const runningTaskIds = collectRunningTaskIds(running);
    const now = Date.now();
    // in_progress is intentionally excluded: it can be set manually from the UI
    // and is never registered as an execution run.
    for (const task of this.findLegacyByStatus('running')) {
      if (runningTaskIds.has(task.id)) continue;
      const updatedAtMs = Date.parse(`${task.updatedAt.replace(' ', 'T')}Z`);
      if (now - updatedAtMs < ORPHAN_GRACE_MS) continue;
      this.failOrphanedTask(this.pinRun(task));
    }
  }

  private failOrphanedTask(task: StuckTask): void {
    const project = this.projectRepo.findById(task.projectId);
    const unitId = resolveUnitId(task, project);
    if (unitId === null) {
      this.logger.warn(`Periodic recovery skip: no unit resolvable for task ${task.id}`);
      return;
    }
    this.logRepo.append(task.run, unitId, 'status_change', {
      status: 'error',
      message: 'Task has no running execution; marked failed by periodic stuck-task detection',
    });
    this.taskRepo.updateStatus(task.run, 'failed');
    this.logger.warn(`Periodic recovery: task ${task.id} (${task.status}) has no running execution -> failed`);
  }

  /** True while some task is waiting for its mux daemon to come back (see runSkippedForDaemon). */
  hasPendingForDaemon(): boolean {
    return this.pendingForDaemon.size > 0;
  }

  /**
   * Recovers only the tasks that were left undone because their mux daemon was unreachable, now that it is
   * reachable. Tasks a run already resumed are not touched again; a task that fails the same way again stays
   * pending for the next connection.
   */
  async runSkippedForDaemon(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      await this.doRun(new Set(this.pendingForDaemon));
    } finally {
      this.isRunning = false;
    }
  }

  private async doRun(onlyTaskIds?: ReadonlySet<number>): Promise<void> {
    const stuckTasks: Task[] = [];
    for (const status of RECOVERABLE_STATUSES) {
      stuckTasks.push(...this.findLegacyByStatus(status));
    }
    if (onlyTaskIds) {
      const wanted = stuckTasks.filter((t) => onlyTaskIds.has(t.id));
      stuckTasks.length = 0;
      stuckTasks.push(...wanted);
    }
    if (stuckTasks.length === 0) return;

    const runningTaskIds = collectRunningTaskIds(this.executeTaskUseCase.getRunning());
    const candidates = stuckTasks.filter((t) => !runningTaskIds.has(t.id));
    // A pending task that is no longer stuck (finished, running again) has nothing left to recover.
    if (onlyTaskIds) for (const id of onlyTaskIds) if (!candidates.some((t) => t.id === id)) this.pendingForDaemon.delete(id);
    if (candidates.length === 0) return;

    this.logger.info(`Startup recovery: found ${candidates.length} stuck task(s)`);

    const tasks = candidates.map((task) => {
      const selectedRun = this.taskRepo.currentRun(task.id);
      return async () => {
        // A task that waited its turn may have been taken over by another run while queued: re-read before pinning
        // and send nothing to a terminal unless it is still the same legacy run selected when the recovery began, and still stuck.
        const fresh = this.taskRepo.findById(task.id);
        if (!fresh || fresh.runEngine !== 'legacy' || !RECOVERABLE_STATUSES.includes(fresh.status)) return;
        const pinned = this.pinRun(fresh);
        if (pinned.run.runId !== selectedRun.runId) return;
        await this.recoverTask(pinned);
      };
    });
    await throttled(tasks, MAX_CONCURRENT);
  }

  /** Any mux operation during recovery can find the daemon down: the task is kept pending for its next connection. */
  private async recoverTask(task: StuckTask): Promise<void> {
    this.pendingForDaemon.delete(task.id);
    try {
      await this.recoverTaskNow(task);
    } catch (err) {
      if (!isWaitingForDaemon(err)) {
        // One task's failure does not keep the others from being recovered.
        this.logger.warn(`Recovery failed for task ${task.id}: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      this.pendingForDaemon.add(task.id);
      this.logger.warn(`Recovery deferred: mux daemon unreachable for task ${task.id}`);
    }
  }

  private async recoverTaskNow(task: StuckTask): Promise<void> {
    const project = this.projectRepo.findById(task.projectId);
    const resolvedUnitId = resolveUnitId(task, project);
    if (resolvedUnitId === null) {
      this.logger.warn(`Recovery skip: no unit resolvable for task ${task.id} (no task.unitId and no project.defaultUnitId)`);
      return;
    }
    const unit = this.unitRepo.findById(resolvedUnitId);
    if (!unit) {
      this.logger.warn(`Recovery skip: unit ${resolvedUnitId} not found for task ${task.id}`);
      return;
    }

    let unitType: UnitType;
    try {
      unitType = this.unitTypeLoader.getOrThrow(unit.unitType);
    } catch {
      this.logger.warn(`Recovery skip: unitType "${unit.unitType}" not found for task ${task.id}`);
      return;
    }

    const resolvedServerName = resolveTaskServerName(task, this.projectServerRepo);
    if (!resolvedServerName) {
      this.logger.warn(`Recovery skip: cannot resolve server for task ${task.id}`);
      return;
    }
    const server = this.serverRepo.findByName(resolvedServerName);
    if (!server) return;
    if (server.type !== 'local' && !usesHttpSignalPath(unit.workerExecutionMode)) return;

    const skipUnavailable = (err: MuxDriverUnavailableError): void => {
      if (isWaitingForDaemon(err)) this.pendingForDaemon.add(task.id);
      this.logger.warn(`Recovery skip: mux driver unavailable for task ${task.id} on server ${resolvedServerName} (${err.kind}: ${err.reason})`);
    };
    let driver: IMuxClient;
    try {
      driver = this.muxDriverRegistry.resolve(server);
    } catch (err) {
      if (!(err instanceof MuxDriverUnavailableError)) throw err;
      skipUnavailable(err);
      return;
    }

    const muxWorkspace = resolveMuxWorkspace(task.projectId, resolvedServerName, this.projectServerRepo);
    // The primary window row's mux_ref names the window (misao: its id); task.tmuxWindow is only the fallback.
    // The window lives in its row's mux (no row: tmux, not the server's default), which must be the one that is available.
    const primaryWin = this.windowRepo.findByTask(task.id).find((w) => isPrimaryTaskWindow(w));
    let windowKind: MuxDriverKind;
    try {
      windowKind = await resolveStoredWindowKind(this.muxDriverRegistry, server, primaryWin, muxWorkspace, task.tmuxWindow || taskResourceName(task.id));
    } catch (err) {
      if (err instanceof MuxDriverUnavailableError) { skipUnavailable(err); return; }
      if (err instanceof AmbiguousWindowKindError) { this.logger.warn(`Recovery skip: task ${task.id}: ${err.message}`); return; }
      throw err;
    }
    const kindAvailability = this.muxDriverRegistry.availabilityFor(windowKind, server);
    if (!kindAvailability.available) {
      skipUnavailable(new MuxDriverUnavailableError(windowKind, kindAvailability.reason));
      return;
    }
    const ref = taskWindowRef({ tmuxWindow: task.tmuxWindow || taskResourceName(task.id) }, primaryWin, muxWorkspace, windowKind)!;

    let handle: PaneHandle;
    try {
      handle = await driver.resolvePane(server, ref, 1);
    } catch (err) {
      if (isWaitingForDaemon(err)) throw err;
      this.logger.warn(`Recovery skip: pane dead for task ${task.id} (${muxWindowTarget(ref)})`);
      return;
    }

    let probe: { alive: boolean; verified: boolean };
    try {
      probe = await driver.probePane(server, handle);
    } catch (err) {
      if (isWaitingForDaemon(err)) throw err;
      this.logger.warn(`Recovery skip: probePane failed for task ${task.id} (${handle})`);
      return;
    }
    if (!probe.alive || !probe.verified) {
      this.logger.warn(`Recovery skip: pane ${!probe.alive ? 'dead' : 'unverified'} for task ${task.id} (${handle})`);
      return;
    }

    const phaseNames = unitType.phases.map((p) => p.name);
    const phase = this.resolvePhase(task, phaseNames);
    if (!phase) {
      this.logger.warn(`Recovery skip: cannot determine phase for task ${task.id} (status=${task.status})`);
      return;
    }

    const phaseDef = unitType.phases.find((p) => p.name === phase);
    if (!phaseDef) {
      this.logger.warn(`Recovery skip: phase "${phase}" not found in unitType "${unit.unitType}" for task ${task.id}`);
      return;
    }

    await driver.sendKeysToHandle(server, handle, ['Escape']);
    await sleep(500);

    const round = phaseDef.planApproval ? readPlanRound({ logRepo: this.logRepo, turnRepo: this.turnRepo }, task.run, phase) : null;
    if (round?.followedUp) {
      const { done, text } = await this.readFollowUp(task, unit, server, round);
      const saved = done && this.savePlan(task, text);
      // Requested changes nobody has seen an answer to are reviewed, whatever the approval setting has become since.
      if (round.instruction?.isRevision || (task.requirePlanApproval && (round.presented || done))) {
        this.returnToReview(task, unit, round.instruction, saved ? 'saved' : done ? 'finished' : text ? 'started' : 'unknown');
        return;
      }
    }
    // The phase's own output is the plan while nothing came after its prompt, or while nobody was ever shown one.
    const ownPlan = round !== null && (!round.followedUp || (!round.presented && !task.planMarkdown));
    const instruction = round?.instruction ?? null;

    if (usesHttpSignalPath(unit.workerExecutionMode)) {
      const turn = this.turnRepo.findLatestByRunPhase(task.run, phase);
      if (turn && this.applyTurnRecovery(task, phase, turn, unit, phaseDef, unitType, ownPlan, instruction)) return;
    }

    const complete = await this.isPhaseComplete(task, phase, unit, phaseDef.pushVerify);

    if (complete) {
      if (phaseDef.planApproval && task.requirePlanApproval) {
        const prompt = ownPlan ? lastPhasePrompt(this.logRepo.findByRun(task.run), phase) : null;
        if (prompt) this.savePlan(task, await this.readRecordedOutput(task, server, prompt));
        this.reviewOwnPlan(task, unit, instruction);
        return;
      }
      const phaseIdx = phaseNames.indexOf(phase);
      const isLastPhase = phaseIdx === phaseNames.length - 1;
      if (isLastPhase) {
        this.taskRepo.updateStatus(task.run, 'review');
        this.logger.info(`Recovery: task ${task.id} last phase "${phase}" already complete -> review`);
        return;
      }
      const nextPhase = phaseNames[phaseIdx + 1];
      if (nextPhase) {
        this.taskRepo.updateStatus(task.run, 'running');
        this.taskRepo.updateCurrentPhase(task.run, nextPhase);
        this.logger.info(`Recovery: task ${task.id} advance ${phase} -> ${nextPhase}`);
      }
    } else {
      if (task.currentPhase !== phase) {
        this.taskRepo.updateStatus(task.run, 'running');
        this.taskRepo.updateCurrentPhase(task.run, phase);
      }
      this.logger.info(`Recovery: task ${task.id} retry current phase ${phase}`);
    }

    this.resume(unit, task);
  }

  private resume(unit: Unit, task: StuckTask): void {
    this.turnRepo.supersedeRunningOfRun(task.run);

    this.executeTaskUseCase.resumeStateMachine(unit.id, task.run)
      .catch((err: Error) => this.logger.warn(`Recovery resume failed for task ${task.id}: ${err.message}`));
  }

  private applyTurnRecovery(task: StuckTask, phase: string, turn: AgentTurn, unit: Unit, phaseDef: UnitTypePhase, unitType: UnitType, ownPlan: boolean, instruction: OpenInstruction | null): boolean {
    if (turn.status === 'questions') return this.recoverQuestions(task, unit, turn);
    if (phaseDef.planApproval && turn.status === 'completed') return this.recoverCompletedPlanning(task, turn, unit, ownPlan, instruction);
    if (phaseDef.testFailedRollbackTo && turn.status === 'test_failed') {
      this.recoverTestFailed(task, unit, phaseDef, unitType);
      return true;
    }
    return false;
  }

  private recoverQuestions(task: StuckTask, unit: Unit, turn: AgentTurn): boolean {
    const questions = this.readTurnQuestions(turn.id);
    if (questions === null) return false;
    this.taskRepo.updateRun(task.run, { pendingQuestions: JSON.stringify(questions) });
    this.taskRepo.updateStatus(task.run, 'waiting_input');
    this.announceWait(task, unit, { status: 'waiting_for_human' });
    this.logger.info(`Recovery: task ${task.id} restored pending questions -> waiting_input`);
    return true;
  }

  private recoverCompletedPlanning(task: StuckTask, turn: AgentTurn, unit: Unit, ownPlan: boolean, instruction: OpenInstruction | null): boolean {
    if (ownPlan) this.savePlan(task, this.readTurnOutput(turn.id));
    if (!task.requirePlanApproval) return false;
    this.reviewOwnPlan(task, unit, instruction);
    return true;
  }

  /** An instruction sent while the first plan was still being made is not in that plan for certain: say so. */
  private reviewOwnPlan(task: StuckTask, unit: Unit, instruction: OpenInstruction | null): void {
    if (instruction) this.returnToReview(task, unit, instruction, 'unknown');
    else this.awaitPlanApproval(task, unit);
  }

  private async readFollowUp(task: StuckTask, unit: Unit, server: ServerConfig, round: PlanRound): Promise<{ done: boolean; text: string | null }> {
    const { prompt, followUpTurn } = round;
    if (!prompt) return { done: false, text: null };
    const overHttp = usesHttpSignalPath(unit.workerExecutionMode);
    const done = overHttp ? followUpTurn?.status === 'completed' : this.findDoneMarkerInSignalFiles(task, prompt);
    const reported = overHttp && done && followUpTurn ? this.readTurnOutput(followUpTurn.id) : null;
    return { done, text: reported ?? await this.readRecordedOutput(task, server, prompt) };
  }

  /** The agent is not resumed: a new planning prompt would not carry what was asked, so a person decides. */
  private returnToReview(task: StuckTask, unit: Unit, instruction: OpenInstruction | null, outcome: InterruptedOutcome): void {
    // A task in progress was taken up again after the review, even when nothing of the instruction got recorded.
    const interrupted = instruction || task.status === 'in_progress';
    this.awaitPlanApproval(task, unit, interrupted ? interruptedPlanMessage(instruction, outcome) : undefined);
  }

  private awaitPlanApproval(task: StuckTask, unit: Unit, message?: string): void {
    // The status comes first: the record closes the instruction for the next recovery, so the hub must not die between
    // the two with the task still running.
    this.taskRepo.updateStatus(task.run, 'phase_review');
    this.announceWait(task, unit, { status: 'phase_review', ...(message && { message }) });
    this.logger.info(`Recovery: task ${task.id} -> phase_review (plan awaiting approval)`);
  }

  /** Records a wait the task was returned to, and tells of it as when it began: its own number, the same notice. */
  private announceWait(task: StuckTask, unit: Unit, content: { status: 'phase_review' | 'waiting_for_human'; message?: string }): void {
    appendLogAndEmit(this.logRepo, this.executeTaskUseCase.events, task.run, unit.id, 'status_change', content);
  }

  /** Keeps the current plan when there is no text to replace it with; returns whether it was replaced. */
  private savePlan(task: StuckTask, output: string | null): boolean {
    if (output === null) return false;
    const { cleanOutput } = extractPhaseSummary(output);
    if (!cleanOutput.trim()) return false;
    this.taskRepo.updateRun(task.run, { planMarkdown: cleanOutput });
    return true;
  }

  /** Read on the host that wrote it (http-signal tasks run on agent servers too), and left there. */
  private async readRecordedOutput(task: StuckTask, server: ServerConfig, prompt: PromptRecord): Promise<string | null> {
    const file = prompt.outputFilePath;
    const recorded = recordedTempFilePathsOnHost([prompt.log], task.id, server.hostProfile?.platform ?? 'linux');
    if (typeof file !== 'string' || !recorded.includes(file)) return null;
    try {
      return await this.executeTaskUseCase.peekPhaseOutput(server, file);
    } catch (err) {
      this.logger.warn(`[recovery] Could not read the plan output of task ${task.id}: ${(err as Error).message}`);
      return null;
    }
  }

  private recoverTestFailed(task: StuckTask, unit: Unit, phaseDef: UnitTypePhase, unitType: UnitType): void {
    const maxSelfReview = task.selfReviewMaxAttempts ?? unit.selfReviewMaxAttempts ?? 2;
    const phaseNames = unitType.phases.map((p) => p.name);
    if (task.selfReviewCount + 1 < maxSelfReview && phaseDef.testFailedRollbackTo) {
      const selfReviewCount = task.selfReviewCount + 1;
      this.taskRepo.updateRun(task.run, { selfReviewCount });
      this.taskRepo.updateStatus(task.run, 'running');
      this.taskRepo.updateCurrentPhase(task.run, phaseDef.testFailedRollbackTo);
      this.logger.info(`Recovery: task ${task.id} test failed -> ${phaseDef.testFailedRollbackTo} (self-review ${selfReviewCount}/${maxSelfReview})`);
    } else {
      const currentIdx = phaseNames.indexOf(phaseDef.name);
      const nextPhase = phaseNames[currentIdx + 1];
      if (nextPhase) {
        this.taskRepo.updateStatus(task.run, 'running');
        this.taskRepo.updateCurrentPhase(task.run, nextPhase);
        this.logger.info(`Recovery: task ${task.id} test failed at self-review limit -> ${nextPhase}`);
      } else {
        this.taskRepo.updateStatus(task.run, 'review');
        this.logger.info(`Recovery: task ${task.id} test failed at self-review limit (last phase) -> review`);
        return;
      }
    }
    this.resume(unit, task);
  }

  private readTurnOutput(turnId: number): string | null {
    const event = this.turnRepo.findLatestEventByType(turnId, 'complete');
    if (!event?.payload) return null;
    try {
      const parsed = JSON.parse(event.payload) as { output?: unknown };
      return typeof parsed.output === 'string' && parsed.output.length > 0 ? parsed.output : null;
    } catch {
      return null;
    }
  }

  private readTurnQuestions(turnId: number): unknown[] | null {
    const event = this.turnRepo.findLatestEventByType(turnId, 'questions');
    if (!event?.payload) return null;
    try {
      const parsed = JSON.parse(event.payload) as { questions?: unknown };
      return Array.isArray(parsed.questions) ? parsed.questions : null;
    } catch {
      return null;
    }
  }

  private resolvePhase(task: StuckTask, phaseNames: string[]): string | null {
    if (task.currentPhase && phaseNames.includes(task.currentPhase)) {
      return task.currentPhase;
    }

    const logs = this.logRepo.findByRun(task.run);
    for (let i = logs.length - 1; i >= 0; i--) {
      if (logs[i].type !== 'command') continue;
      try {
        const parsed = JSON.parse(logs[i].content) as Record<string, unknown>;
        if (parsed.type === 'phase_prompt' && typeof parsed.phase === 'string') {
          if (phaseNames.includes(parsed.phase)) return parsed.phase;
        }
      } catch { /* skip */ }
    }

    return null;
  }

  private async isPhaseComplete(task: StuckTask, phase: string, unit: Unit, pushVerify: boolean): Promise<boolean> {
    const latestTurn = this.turnRepo.findLatestByRunPhase(task.run, phase);

    if (latestTurn && latestTurn.status !== 'running' && latestTurn.status !== 'superseded') {
      if (latestTurn.status === 'completed') return true;
      if (!pushVerify) return false;
    } else if (unit.workerExecutionMode === 'tmux-pipe') {
      const prompt = lastPhasePrompt(this.logRepo.findByRun(task.run), phase);
      if (prompt && this.findDoneMarkerInSignalFiles(task, prompt)) return true;
      if (!pushVerify) return false;
    } else if (!pushVerify) {
      return false;
    }

    if (pushVerify) {
      return this.executeTaskUseCase.isPushCompleted(task.run);
    }

    return false;
  }

  private findDoneMarkerInSignalFiles(task: StuckTask, prompt: PromptRecord): boolean {
    const { doneMarker } = prompt;
    if (!doneMarker) return false;

    // The path the phase recorded when it started wins; the folders the hub places signal files in (including the legacy
    // Unix /tmp) cover phases started before the path was recorded.
    const recorded = recordedSignalFilePath(prompt.signalFilePath, task.id);
    const candidates = recorded ? [recorded] : [];
    // A file counts only if it holds this phase's marker (with its nonce), so reading the older form too is safe.
    const sigPrefixes = TaskTempFiles.signalPrefixesForTask(task.id);
    for (const dir of this.taskTempFiles.hubScanDirs()) {
      try {
        for (const f of fs.readdirSync(dir)) {
          if (sigPrefixes.some((prefix) => f.startsWith(prefix)) && f.endsWith('.log')) candidates.push(path.join(dir, f));
        }
      } catch (err) {
        this.logger.warn(`[recovery] Could not read ${dir} for signal files of task ${task.id}: ${(err as Error).message}`);
      }
    }
    for (const file of candidates) {
      try {
        if (fs.readFileSync(file, 'utf-8').includes(doneMarker)) return true;
      } catch {
        // gone or unreadable: not evidence of completion
      }
    }
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function throttled(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  const executing = new Set<Promise<void>>();
  for (const task of tasks) {
    const p = task().finally(() => { executing.delete(p); });
    executing.add(p);
    if (executing.size >= limit) {
      await Promise.race(executing);
    }
  }
  await Promise.all(executing);
}
