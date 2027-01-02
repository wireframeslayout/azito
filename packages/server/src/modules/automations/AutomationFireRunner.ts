// Lock order: an automation's lock, then its thread family's (never the other way round). No wait for a person or for a stop is held in it.
import { isStoppedByPerson } from '../../shared/db/stoppedByPerson';
import { KeyedMutex } from '../../shared/keyedMutex';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { RunRef } from '../runs/Run';
import type { SqliteRunRepository } from '../runs/SqliteRunRepository';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ThreadError } from '../threads/Thread';
import type { WorkflowRunSnapshot } from '../workflows/snapshot/RunSnapshotContent';
import type { AnnounceRun } from '../workflows/start/announceRun';
import { problem, type StartProblem } from '../workflows/start/problems';
import { WorkflowRunError, type WorkflowRunStarter } from '../workflows/start/WorkflowRunStarter';
import type { SqliteRunStepRepository } from '../workflows/steps/SqliteRunStepRepository';
import type { SqliteStepsRunStore } from '../workflows/steps/SqliteStepsRunStore';
import type { AutomationFire, FireInput } from './AutomationFire';
import type { Automation, AutomationAudit } from './Automation';
import type { AutomationFireThreads } from './AutomationFireThreads';
import type { AutomationOutcomes, FireResult } from './AutomationOutcomes';
import type { AutomationWorktreeCleanup } from './AutomationWorktreeCleanup';
import { checkDueFire, refusalNow, type DueCheckDeps, type DueVerdict } from './checkDueFire';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

/** How often the fires not ended are looked at again. */
const LOOK_EVERY_MS = 60_000;
/** How long a fire of a time, or one tried, waits for room on its server. */
const ROOM_WAIT_MS = 10 * 60_000;

export interface AutomationFireRunnerDeps {
  fires: SqliteAutomationFireRepository;
  automations: Pick<SqliteAutomationRepository, 'find'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  fireThreads: Pick<AutomationFireThreads, 'make' | 'putAway' | 'putAwayUnused'>;
  outcomes: Pick<AutomationOutcomes, 'record' | 'changed'>;
  /** Clears away the worktree of a fire that ended with its run done. */
  cleanup: Pick<AutomationWorktreeCleanup, 'enqueue' | 'recover' | 'close'>;
  /** What a fire is held to before it is started. */
  check: DueCheckDeps;
  starter: Pick<WorkflowRunStarter, 'startFromSnapshot' | 'stop'>;
  runs: Pick<SqliteRunRepository, 'findByStartRequest'>;
  store: Pick<SqliteStepsRunStore, 'isActive' | 'status'>;
  rows: Pick<SqliteRunStepRepository, 'list' | 'stopPending'>;
  announce: AnnounceRun;
  auditLog: AutomationAudit;
  notificationBus: Pick<NotificationBus, 'emit'>;
  now(): number;
  warn(message: string): void;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Takes a fire from its record to the end of its run. Everything is read again from the database, so the same call takes
 * up what a restart of the hub left.
 */
export class AutomationFireRunner {
  private readonly locks = new KeyedMutex();
  private timer: NodeJS.Timeout | null = null;
  /** The fires being taken up now. */
  private readonly takenUp = new Set<number>();
  /** How many changes, turnings off and removals of each automation are under way. */
  private readonly held = new Map<number, number>();
  private closed = false;

  constructor(private readonly deps: AutomationFireRunnerDeps) {}

  /** What starts, changes, removes and cancels of one automation go through, one at a time. */
  locked<T>(automationId: number, work: () => Promise<T>): Promise<T> {
    return this.locks.withLock(String(automationId), work);
  }

  /**
   * Keeps runs of an automation from being made from the moment a person asks for something that takes it away, which
   * may then have to wait for the lock. The call returned lets go.
   */
  hold(automationId: number): () => void {
    this.held.set(automationId, (this.held.get(automationId) ?? 0) + 1);
    return () => {
      const left = this.held.get(automationId)! - 1;
      if (left === 0) this.held.delete(automationId);
      else this.held.set(automationId, left);
    };
  }

  isHeld(automationId: number): boolean {
    return this.held.has(automationId);
  }

  /** Takes up what is not ended, and looks again from time to time. */
  start(): void {
    if (this.closed || this.timer) return;
    this.timer = setInterval(() => void this.recover(), LOOK_EVERY_MS);
    this.timer.unref();
    void this.recover();
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.deps.cleanup.close();
  }

  /** Takes up each fire not ended. One that takes long holds up neither the others nor the next look at them. */
  async recover(): Promise<void> {
    if (this.closed) return;
    // Not waited for: a removal holds up no start.
    void this.deps.cleanup.recover();
    await Promise.all(this.deps.fires.unfinished().filter(({ id }) => !this.takenUp.has(id)).map((fire) => this.takeUp(fire)));
  }

  private async takeUp({ id, automationId }: AutomationFire): Promise<void> {
    this.takenUp.add(id);
    try {
      const toStop = await this.locked(automationId, () => this.advance(id));
      if (toStop) await this.stopAndSettle(toStop);
    } catch (err) {
      this.deps.warn(`[automations] fire ${id} could not be taken up: ${messageOf(err)}`);
    } finally {
      this.takenUp.delete(id);
    }
  }

  /** The fire's own run: another run of its thread is not it. */
  runOf(fire: AutomationFire): RunRef | null {
    const run = this.deps.runs.findByStartRequest(fire.startRequestId);
    return run && run.taskId === fire.childThreadId ? run : null;
  }

  /** The fires counted against `maxParallel`: to be started, at work, or not seen to have stopped. */
  atWork(automationId: number): AutomationFire[] {
    return this.deps.fires.mayBeAtWork(automationId).filter((fire) => {
      if (fire.state === 'reserved') return true;
      const run = this.runOf(fire);
      return run !== null && this.isUnderWay(run);
    });
  }

  /**
   * Goes on with a fire. Called with the automation's lock held. Resolves with the fire when its run is to be stopped,
   * which the caller does with `stopAndSettle` once it has let go of the lock.
   */
  async advance(fireId: number): Promise<AutomationFire | null> {
    // Looked at first: the database of a hub that has stopped is not read.
    if (this.closed) return null;
    let fire = this.deps.fires.find(fireId);
    if (!fire) return null;
    if (fire.state === 'reserved') {
      const run = this.runOf(fire);
      if (!run) {
        await this.startReserved(fire);
        return null;
      }
      this.markStarted(fire, run.runId);
      fire = this.deps.fires.find(fireId)!;
    }
    const run = fire.state === 'started' ? this.runOf(fire) : null;
    // Called off, or ended with a partner not seen to have stopped.
    if (run && this.isUnderWay(run) && (fire.cancelRequested || !this.deps.store.isActive(run))) return fire;
    this.settle(fire.id);
    return null;
  }

  /**
   * Writes that a fire is to be cancelled: with no run it is cancelled at once, a run is left for `stopAndSettle`. Called
   * with the automation's lock held.
   */
  async callOff(fireId: number): Promise<void> {
    const fire = this.deps.fires.find(fireId)!;
    const run = this.runOf(fire);
    if (run) {
      this.deps.fires.requestCancel(fire.id);
      this.deps.fires.setStarted(fire.id, run.runId);
    } else if (fire.state === 'reserved' || fire.state === 'waiting_approval') {
      this.deps.fires.setCancelled(fire.id, 'cancelled_by_user');
      return this.afterNoRun(fire);
    }
    this.settle(fire.id);
  }

  /**
   * Stops the run of a fire, if it has one under way, and writes what it came to. Throws while it is not seen to have
   * stopped. Called without the automation's lock: a partner may take long to stop.
   */
  async stopAndSettle(fire: AutomationFire): Promise<void> {
    const run = this.runOf(fire);
    if (run && this.isUnderWay(run)) await this.deps.starter.stop(run.taskId, run.runId);
    await this.locked(fire.automationId, async () => this.settle(fire.id));
  }

  /** Puts away what was made for fires that were cancelled with no run. */
  async discard(fires: AutomationFire[]): Promise<void> {
    for (const fire of fires) await this.afterNoRun(fire);
  }

  /** Told of every change of a run, inside that run's lock: one look by two indexes, and at most one row written. */
  runChanged(run: RunRef): void {
    if (this.closed) return;
    try {
      const fire = this.deps.fires.startedWith(run);
      if (fire) this.settle(fire.id);
    } catch (err) {
      this.deps.warn(`[automations] the end of run ${run.runId} was not taken in: ${messageOf(err)}`);
    }
  }

  private isUnderWay(run: RunRef): boolean {
    return this.deps.store.isActive(run) || this.deps.rows.stopPending(run.runId).length > 0;
  }

  /** Writes what a started fire's run came to, once it has ended. */
  private settle(fireId: number): void {
    const fire = this.deps.fires.find(fireId);
    if (fire?.state !== 'started') return;
    const run = this.runOf(fire);
    if (!run) {
      this.deps.outcomes.record(fire, 'neither', () => this.deps.fires.setFailed(fire.id, 'run_gone', 'The run of the fire is gone', null));
    } else {
      // Also a run that has ended is not over while a partner of it may still be at work.
      if (this.isUnderWay(run)) return;
      const rows = this.deps.rows.list(run.runId);
      const byPerson = fire.cancelRequested || rows.some((row) => isStoppedByPerson(row.reason));
      const status = this.deps.store.status(run);
      // A thread put away after its run had finished says `archived` of it.
      const completed = status === 'review' || (status === 'archived' && !byPerson && rows.length > 0);
      const result: FireResult = completed ? 'success' : byPerson ? 'neither' : 'failure';
      let due = false;
      this.deps.outcomes.record(fire, result, () => {
        if (!completed) return this.deps.fires.setEnded(fire.id, 'stopped', byPerson ? 'stopped_by_user' : 'stopped_by_hub');
        due = this.deps.fires.setEnded(fire.id, 'completed', null);
        if (due) this.deps.fires.setCleanupDue(fire.id, new Date(this.deps.now()).toISOString());
        return due;
      });
      if (due) this.deps.cleanup.enqueue(fire.id);
    }
    this.changed(fire.automationId);
  }

  private async startReserved(fire: AutomationFire): Promise<void> {
    const automation = this.deps.automations.find(fire.automationId);
    if (!automation) return;
    const verdict = fire.kind === 'due'
      ? await checkDueFire(fire, this, this.deps.check)
      : refusalNow(fire.id, this, this.deps.check);
    if (this.closed) return;
    if (verdict?.type === 'ask_again') return this.askAgain(fire, automation, verdict.input, verdict.reason);
    if (verdict && !this.apply(fire, verdict)) {
      if (verdict.type !== 'wait') await this.afterNoRun(fire);
      return;
    }
    try {
      const childThreadId = fire.childThreadId ?? await this.deps.fireThreads.make(fire, automation);
      const { snapshot: written, fingerprint } = this.deps.fires.startsFrom(fire.id);
      const snapshot = JSON.parse(written) as WorkflowRunSnapshot;
      const run = await this.deps.starter.startFromSnapshot(childThreadId, {
        snapshot, projectId: automation.projectId, fingerprint, serverName: snapshot.target.server.name!, requestId: fire.startRequestId,
      }, () => this.lastLook(fire.id));
      if (!this.markStarted(fire, run.id)) return this.stopUnwanted(fire.id, { taskId: childThreadId, runId: run.id });
      this.changed(automation.id);
      this.settle(fire.id);
    } catch (err) {
      await this.startRefused(fire.id, err);
    }
  }

  /** False when the fire was no longer to be started. One started without approval is put on record. */
  private markStarted(fire: AutomationFire, runId: number): boolean {
    if (!this.deps.fires.setStarted(fire.id, runId)) return false;
    if (fire.unattendedAuthorId !== null) this.recordUnattended(fire, runId);
    return true;
  }

  /** Who wrote the issue and its number: never its text. A failed write does not undo the start. */
  private recordUnattended({ id, automationId, unattendedAuthorId, input }: AutomationFire, runId: number): void {
    const detail = { automationId, fireId: id, runId, issue: input.issue!.number, authorId: unattendedAuthorId, author: input.author };
    try {
      this.deps.auditLog.record({ actorClass: 'runtime', actorId: null, event: 'automation.fire_started_unattended', detail });
    } catch (err) {
      this.deps.warn(`[automations] the start of fire ${id} without approval was not recorded: ${messageOf(err)}`);
    }
  }

  /**
   * Writes down what a verdict makes of a fire with no run. True when its run is to be started, with what it starts from
   * written down.
   */
  private apply(fire: AutomationFire, verdict: Exclude<DueVerdict, { type: 'ask_again' }>): boolean {
    switch (verdict.type) {
      case 'start':
        return this.deps.fires.setSnapshot(fire.id, JSON.stringify(verdict.snapshot), verdict.fingerprint);
      case 'cancel':
        this.deps.fires.setCancelled(fire.id, verdict.reason);
        break;
      case 'skip':
        this.deps.fires.setSkipped(fire.id, verdict.reason);
        break;
      case 'changed':
        this.deps.outcomes.changed(fire, () => this.deps.fires.setSkipped(fire.id, 'settings_changed'));
        break;
      case 'failed':
        this.deps.outcomes.record(fire, 'failure', () => this.deps.fires.setFailed(fire.id, verdict.reason, verdict.detail, null));
        break;
      case 'wait':
        if (verdict.reason !== undefined && fire.reason !== verdict.reason) {
          this.deps.fires.setReason(fire.id, verdict.reason);
          this.changed(fire.automationId);
        }
        break;
    }
    return false;
  }

  /** A person is asked about `input`: what the issue says now, or the copy that was about to start without one. */
  private async askAgain(fire: AutomationFire, automation: Automation, input: FireInput, reason: string): Promise<void> {
    if (!this.deps.fires.askAgain(fire.id, input, reason)) return;
    const { id, threadId, projectId } = automation;
    this.changed(id);
    this.deps.notificationBus.emit({
      type: 'automation:approval_waiting', payload: { automationId: id, threadId, projectId, numbers: [input.issue!.number] },
    });
    // After the fire has let go of it: a thread put away takes the fire that holds it along.
    if (fire.childThreadId !== null) await this.deps.fireThreads.putAway(fire.childThreadId, fire);
  }

  /** Asked at the moment the run is made: what turns the fire away is written at once, and the start refused. */
  private lastLook(fireId: number): StartProblem | null {
    const refusal = refusalNow(fireId, this, this.deps.check);
    if (!refusal) return null;
    const fire = this.deps.fires.find(fireId);
    if (fire) this.apply(fire, refusal);
    return refusal.type === 'wait'
      ? problem('fire_waits', 'The fire is not to be started now')
      : problem('fire_called_off', 'The fire is no longer to be started');
  }

  /** A run nobody is waiting for must not go on unnoticed. */
  private stopUnwanted(fireId: number, run: RunRef): void {
    this.deps.warn(`[automations] run ${run.runId} was made for fire ${fireId}, which was over already: it is stopped`);
    this.deps.fires.recordUnwantedRun(fireId, run.runId);
    void this.deps.starter.stop(run.taskId, run.runId)
      .catch((err) => this.deps.warn(`[automations] run ${run.runId} of fire ${fireId} has not stopped: ${messageOf(err)}`));
  }

  private async startRefused(fireId: number, err: unknown): Promise<void> {
    const fire = this.deps.fires.find(fireId);
    // What fails because the hub stops is not kept: the next start takes the fire up.
    if (this.closed || !fire) return;
    if (fire.state !== 'reserved') {
      // Cancelled or skipped while the start was waiting, so no run was made of it.
      if (!this.runOf(fire)) await this.afterNoRun(fire);
      return;
    }
    const run = this.runOf(fire);
    if (run && this.deps.store.isActive(run)) {
      this.markStarted(fire, run.runId);
      return this.changed(fire.automationId);
    }
    const code = err instanceof WorkflowRunError || err instanceof ThreadError ? err.code : 'unexpected_error';
    if (run) {
      this.deps.outcomes.record(fire, 'failure', () => this.deps.fires.setFailed(fire.id, 'start_failed', messageOf(err), run.runId));
    } else if (code === 'fire_waits') {
      // Stays to be started: a later look takes it up.
      return;
    } else if (err instanceof ResourceExhaustedError) {
      const since = fire.waitingSince === null ? this.deps.now() : Date.parse(fire.waitingSince);
      // A fire of an issue waits its turn: given up, its issue would be taken again, to fail again.
      if ((fire.kind === 'due' && fire.input.issue) || this.deps.now() - since < ROOM_WAIT_MS) {
        this.deps.fires.setWaiting(fire.id, 'insufficient_resources', err.message, new Date(since).toISOString());
        return this.changed(fire.automationId);
      }
      this.deps.outcomes.record(fire, 'neither', () => this.deps.fires.setFailed(fire.id, 'resources_timeout', err.message, null));
      if (fire.childThreadId !== null) this.deps.announce(fire.childThreadId, 'failed');
    } else {
      this.deps.outcomes.record(fire, 'failure', () => this.deps.fires.setFailed(fire.id, code, messageOf(err), null));
    }
    await this.afterNoRun(fire);
  }

  private async afterNoRun(fire: AutomationFire): Promise<void> {
    this.changed(fire.automationId);
    await this.deps.fireThreads.putAwayUnused(fire);
  }

  /** The automation's thread shows its fires: its screens read again. */
  private changed(automationId: number): void {
    const automation = this.deps.automations.find(automationId);
    if (automation) this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: automation.threadId } });
  }
}
