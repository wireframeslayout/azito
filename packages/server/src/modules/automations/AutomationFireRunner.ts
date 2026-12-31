// Lock order: an automation's lock, then its thread family's (never the other way round). No wait for a person is held in it.
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { KeyedMutex } from '../../shared/keyedMutex';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { RunRef } from '../runs/Run';
import type { SqliteRunRepository } from '../runs/SqliteRunRepository';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ThreadError } from '../threads/Thread';
import type { ThreadArchiveService } from '../threads/ThreadArchiveService';
import type { WorkflowRunSnapshot } from '../workflows/snapshot/RunSnapshotContent';
import type { AnnounceRun } from '../workflows/start/announceRun';
import { WorkflowRunError, type WorkflowRunStarter } from '../workflows/start/WorkflowRunStarter';
import type { SqliteRunStepRepository } from '../workflows/steps/SqliteRunStepRepository';
import type { SqliteStepsRunStore } from '../workflows/steps/SqliteStepsRunStore';
import type { Automation } from './Automation';
import type { AutomationFire } from './AutomationFire';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

/** How often the fires not ended are looked at again. */
const LOOK_EVERY_MS = 60_000;
/** How long a fire waits for room on its server. */
const ROOM_WAIT_MS = 10 * 60_000;

export interface AutomationFireRunnerDeps {
  fires: SqliteAutomationFireRepository;
  automations: Pick<SqliteAutomationRepository, 'find'>;
  threads: Pick<SqliteThreadRepository, 'find' | 'create'>;
  threadArchive: Pick<ThreadArchiveService, 'underParent' | 'archiveIfUntouched'>;
  starter: Pick<WorkflowRunStarter, 'startFromSnapshot' | 'stop'>;
  runs: Pick<SqliteRunRepository, 'findByStartRequest'>;
  store: Pick<SqliteStepsRunStore, 'isActive' | 'status'>;
  rows: Pick<SqliteRunStepRepository, 'list' | 'stopPending'>;
  /** Whether the hub may not start anything now (an upgrade not confirmed yet). */
  isBlocked(): boolean;
  announce: AnnounceRun;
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
  private looking = false;
  private closed = false;

  constructor(private readonly deps: AutomationFireRunnerDeps) {}

  /** What starts, changes, removes and cancels of one automation go through, one at a time. */
  locked<T>(automationId: number, work: () => Promise<T>): Promise<T> {
    return this.locks.withLock(String(automationId), work);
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
  }

  async recover(): Promise<void> {
    if (this.looking || this.closed) return;
    this.looking = true;
    try {
      for (const { id, automationId } of this.deps.fires.unfinished()) {
        try {
          await this.locked(automationId, () => this.advance(id));
        } catch (err) {
          this.deps.warn(`[automations] fire ${id} could not be taken up: ${messageOf(err)}`);
        }
      }
    } finally {
      this.looking = false;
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

  /** Goes on with a fire. Called with the automation's lock held. */
  async advance(fireId: number): Promise<void> {
    // Looked at first: the database of a hub that has stopped is not read.
    if (this.closed) return;
    const fire = this.deps.fires.find(fireId);
    if (!fire) return;
    if (fire.state === 'reserved') {
      const run = this.runOf(fire);
      if (!run) return this.startReserved(fire);
      this.deps.fires.setStarted(fire.id, run.runId);
    }
    if (fire.cancelRequested) await this.stopRun(fire);
    this.settle(fire.id);
  }

  /**
   * A fire with no run never starts; a run is stopped, and this returns once it is seen to have. Called with the
   * automation's lock held.
   */
  async cancel(fireId: number): Promise<void> {
    const fire = this.deps.fires.find(fireId)!;
    const run = this.runOf(fire);
    if (!run) {
      if (fire.state !== 'reserved') return this.settle(fire.id);
      this.deps.fires.setCancelled(fire.id, 'cancelled_by_user');
      return this.afterNoRun(fire);
    }
    this.deps.fires.requestCancel(fire.id);
    this.deps.fires.setStarted(fire.id, run.runId);
    await this.stopRun(fire);
    this.settle(fire.id);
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

  private async stopRun(fire: AutomationFire): Promise<void> {
    const run = this.runOf(fire);
    if (run && this.isUnderWay(run)) await this.deps.starter.stop(run.taskId, run.runId);
  }

  /** Writes what a started fire's run came to, once it has ended. */
  private settle(fireId: number): void {
    const fire = this.deps.fires.find(fireId);
    if (fire?.state !== 'started') return;
    const run = this.runOf(fire);
    if (!run) {
      this.deps.fires.setFailed(fire.id, 'run_gone', 'The run of the fire is gone', null);
    } else {
      if (this.deps.store.isActive(run)) return;
      const rows = this.deps.rows.list(run.runId);
      const byPerson = fire.cancelRequested || rows.some((row) => row.reason?.startsWith('stopped_by_user'));
      const status = this.deps.store.status(run);
      // A thread put away after its run had finished says `archived` of it.
      const completed = status === 'review' || (status === 'archived' && !byPerson && rows.length > 0);
      if (completed) this.deps.fires.setEnded(fire.id, 'completed', null);
      else this.deps.fires.setEnded(fire.id, 'stopped', byPerson ? 'stopped_by_user' : 'stopped_by_hub');
    }
    this.changed(fire.automationId);
  }

  private async startReserved(fire: AutomationFire): Promise<void> {
    const automation = this.deps.automations.find(fire.automationId);
    if (!automation) return;
    const parent = this.deps.threads.find(automation.threadId);
    const calledOff = fire.cancelRequested ? 'cancelled_by_user' : !parent || parent.archivedAt !== null ? 'thread_archived' : null;
    if (calledOff) {
      this.deps.fires.setCancelled(fire.id, calledOff);
      return this.afterNoRun(fire);
    }
    if (this.deps.isBlocked()) return;
    try {
      const childThreadId = fire.childThreadId ?? await this.makeChildThread(fire, automation);
      const { snapshot: written, fingerprint } = this.deps.fires.startsFrom(fire.id);
      const snapshot = JSON.parse(written) as WorkflowRunSnapshot;
      const run = await this.deps.starter.startFromSnapshot(childThreadId, {
        snapshot, fingerprint, serverName: snapshot.target.server.name!, requestId: fire.startRequestId,
      });
      this.deps.fires.setStarted(fire.id, run.id);
      this.changed(automation.id);
      this.settle(fire.id);
    } catch (err) {
      await this.startRefused(fire.id, err);
    }
  }

  private async makeChildThread(fire: AutomationFire, automation: Automation): Promise<number> {
    const id = await this.deps.threadArchive.underParent(automation.threadId, () => {
      const child = this.deps.threads.create({ title: fire.input.title, projectId: automation.projectId, parentId: automation.threadId });
      if (!this.deps.fires.setChildThread(fire.id, child.id)) throw new Error(`Fire ${fire.id} is no longer to be started`);
      return child.id;
    });
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: id } });
    return id;
  }

  private async startRefused(fireId: number, err: unknown): Promise<void> {
    const fire = this.deps.fires.find(fireId);
    // What fails because the hub stops is not kept: the next start takes the fire up.
    if (this.closed || fire?.state !== 'reserved') return;
    const run = this.runOf(fire);
    if (run && this.deps.store.isActive(run)) {
      this.deps.fires.setStarted(fire.id, run.runId);
      return this.changed(fire.automationId);
    }
    if (run) {
      this.deps.fires.setFailed(fire.id, 'start_failed', messageOf(err), run.runId);
    } else if (err instanceof ResourceExhaustedError) {
      const since = fire.waitingSince === null ? this.deps.now() : Date.parse(fire.waitingSince);
      if (this.deps.now() - since < ROOM_WAIT_MS) {
        this.deps.fires.setWaiting(fire.id, 'insufficient_resources', err.message, new Date(since).toISOString());
        return this.changed(fire.automationId);
      }
      this.deps.fires.setFailed(fire.id, 'resources_timeout', err.message, null);
      if (fire.childThreadId !== null) this.deps.announce(fire.childThreadId, 'failed');
    } else {
      const code = err instanceof WorkflowRunError || err instanceof ThreadError ? err.code : 'unexpected_error';
      this.deps.fires.setFailed(fire.id, code, messageOf(err), null);
    }
    await this.afterNoRun(fire);
  }

  /** A thread made for a run that was never made is put away, unless someone has used it since. */
  private async afterNoRun(fire: AutomationFire): Promise<void> {
    this.changed(fire.automationId);
    const childThreadId = this.deps.fires.find(fire.id)?.childThreadId ?? null;
    if (childThreadId === null || !this.deps.fires.isUntouched(childThreadId)) return;
    try {
      await this.deps.threadArchive.archiveIfUntouched(childThreadId, OPERATOR_PRINCIPAL, () => this.deps.fires.isUntouched(childThreadId));
      this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: childThreadId } });
    } catch (err) {
      this.deps.warn(`[automations] thread ${childThreadId} of fire ${fire.id} was not put away: ${messageOf(err)}`);
    }
  }

  /** The automation's thread shows its fires: its screens read again. */
  private changed(automationId: number): void {
    const automation = this.deps.automations.find(automationId);
    if (automation) this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: automation.threadId } });
  }
}
