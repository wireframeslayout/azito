// The worktree of a fire that ended with its run done is removed when nothing would be lost with it. This says when, and
// keeps the record of it; the removal itself is the one every run worktree goes through.
import { hostPathFor } from '@azito/shared';
import { taskResourceName } from '../../shared/resourceNames';
import { mapWithConcurrency } from '../../shared/utils/mapWithConcurrency';
import { keptFor, type KeptReason } from '../git/keptReason';
import { dropIfEmpty, leftoverBranch } from '../git/leftoverBranch';
import { baseBranchRef } from '../git/namedBranchRef';
import { runGit } from '../git/runGit';
import { putBackAside } from '../git/waitUntilFree';
import type { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { RunRef } from '../runs/Run';
import type { SqliteRunRepository } from '../runs/SqliteRunRepository';
import type { IServerRepository } from '../servers/Server';
import type { IServerTransport } from '../servers/transport/ServerTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { KeptWorktree, StepsPlace, TaskCleanupService } from '../tasks/TaskCleanupService';
import type { ThreadGate } from '../threads/ThreadGate';
import type { SqliteRunStepRepository } from '../workflows/steps/SqliteRunStepRepository';
import type { SqliteStepsRunStore } from '../workflows/steps/SqliteStepsRunStore';
import type { StepRunner } from '../workflows/steps/StepRunner';
import type { AutomationFire } from './AutomationFire';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

/** How long a removal that could not be made is tried again before the folder is said to be kept. */
const TRY_FOR_MS = 10 * 60_000;
/** What may be another way a moment later. */
const PASSING: ReadonlySet<KeptReason['code']> = new Set(['in_use', 'conversation_at_work', 'check_failed']);
/** How many folders are looked for at once. */
const FOLDERS_AT_ONCE = 8;

export interface AutomationWorktreeCleanupDeps {
  fires: SqliteAutomationFireRepository;
  automations: Pick<SqliteAutomationRepository, 'find' | 'transaction'>;
  worktrees: Pick<TaskCleanupService, 'removeStepsWorktreeWhenDue'>;
  runs: Pick<SqliteRunRepository, 'latest' | 'worktreeBaseCommit' | 'hasPullRequest' | 'branchOfAnotherTask' | 'forgetWorktree'>;
  store: Pick<SqliteStepsRunStore, 'isActive' | 'snapshot'>;
  rows: Pick<SqliteRunStepRepository, 'stopPending'>;
  steps: Pick<StepRunner, 'letGoFinished'>;
  gate: Pick<ThreadGate, 'assertProjectOpen'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  transportFactory: Pick<TransportFactory, 'getTransport'>;
  worktreeServiceFactory: Pick<WorktreeServiceFactory, 'create'>;
  notificationBus: Pick<NotificationBus, 'emit'>;
  now(): number;
  warn(message: string): void;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class AutomationWorktreeCleanup {
  /** One removal after another: however many fires end, git is asked one thing at a time. */
  private tail: Promise<void> = Promise.resolve();
  private readonly queued = new Set<number>();
  private current: { automationId: number; done: Promise<void> } | null = null;
  private closed = false;

  constructor(private readonly deps: AutomationWorktreeCleanupDeps) {}

  /** Looks at the fire's worktree once what was asked for before has been looked at. */
  enqueue(fireId: number): void {
    if (this.closed || this.queued.has(fireId)) return;
    this.queued.add(fireId);
    this.tail = this.tail
      .then(() => this.take(fireId))
      .catch((err: unknown) => this.deps.warn(`[automations] the worktree of fire ${fireId} was not looked at: ${messageOf(err)}`))
      .finally(() => { this.queued.delete(fireId); });
  }

  /** Takes up what is not done with, also after a restart of the hub. Resolves once all that is queued is looked at. */
  recover(): Promise<void> {
    if (this.closed) return Promise.resolve();
    for (const id of this.deps.fires.cleanupUnfinished()) this.enqueue(id);
    return this.tail;
  }

  /** Resolves once no worktree of the automation is being looked at. */
  settled(automationId: number): Promise<void> {
    return this.current?.automationId === automationId ? this.current.done : Promise.resolve();
  }

  close(): void {
    this.closed = true;
  }

  /** How many folders of fires that are over are not seen to be gone. */
  async worktreesLeft(automationId: number): Promise<number> {
    const found = await mapWithConcurrency(this.deps.fires.worktreesOfEndedFires(automationId), FOLDERS_AT_ONCE, async ({ serverName, path }) => {
      const server = serverName === null ? null : this.deps.serverRepo.findByName(serverName);
      if (!server) return true;
      try {
        return await this.deps.transportFactory.getTransport(server).files().stat(path) !== null;
      } catch {
        // Not seen to be gone.
        return true;
      }
    });
    return found.filter(Boolean).length;
  }

  private async take(fireId: number): Promise<void> {
    if (this.closed) return;
    const fire = this.deps.fires.find(fireId);
    const state = fire?.cleanup?.state;
    if (!fire || (state !== 'pending' && state !== 'removing')) return;
    let done!: () => void;
    this.current = { automationId: fire.automationId, done: new Promise((resolve) => { done = resolve; }) };
    try {
      await this.clear(fire);
    } finally {
      this.current = null;
      done();
    }
  }

  private async clear(fire: AutomationFire): Promise<void> {
    const automation = this.deps.automations.find(fire.automationId);
    if (!automation || fire.childThreadId === null || fire.runId === null) return this.deps.fires.dropCleanup(fire.id);
    // A project being deleted clears its folders itself; one that is not deleted after all is looked at again.
    this.deps.gate.assertProjectOpen(automation.projectId);
    const run = { taskId: fire.childThreadId, runId: fire.runId };
    if (fire.cleanup!.state === 'removing') return this.afterCutOff(fire, run);
    if (!this.isLatest(run)) return this.deps.fires.dropCleanup(fire.id);
    if (this.isUnderWay(run)) return;
    const result = await this.deps.worktrees.removeStepsWorktreeWhenDue({ taskId: run.taskId }, {
      keeps: (place) => this.keeps(fire, run, place),
      removed: (place) => this.removed(fire.id, run, place.transport, place.repoDir, place.path),
    });
    if (this.closed) return;
    if (result === 'absent') this.deps.fires.dropCleanup(fire.id);
    else if (result !== 'removed') await this.kept(fire, run, result);
    this.tell(fire.automationId);
  }

  private isLatest(run: RunRef): boolean {
    return this.deps.runs.latest(run.taskId)?.id === run.runId;
  }

  private isUnderWay(run: RunRef): boolean {
    return this.deps.store.isActive(run) || this.deps.rows.stopPending(run.runId).length > 0;
  }

  /**
   * Why the worktree stays beyond what it holds uncommitted, or null: then it is written down as being removed. Asked with
   * the folder held, so that nothing begins in it from here on.
   */
  private async keeps(fire: AutomationFire, run: RunRef, { path, branch, repoDir, transport }: StepsPlace): Promise<KeptReason | null> {
    if (!await this.deps.steps.letGoFinished(run.taskId)) return keptFor('conversation_at_work', 'a conversation of the run is at work');
    const head = await runGit(transport, path, ['symbolic-ref', '--quiet', 'HEAD']);
    if (head.exitCode !== 0 || head.stdout.trim() !== `refs/heads/${branch}`) return keptFor('not_on_branch', `it is not on branch ${branch}`);
    const start = this.deps.runs.worktreeBaseCommit(run.runId);
    const target = this.deps.store.snapshot(run)?.target;
    if (start === null || !target?.branches.base) return keptFor('check_failed', 'what it started from is not on record', 'no start commit');
    const { base } = target.branches;
    if (await this.commitOfBase(transport, repoDir, base) !== start) {
      return keptFor('check_failed', `branch ${base} is gone or has moved since the run started`, base);
    }
    if (await leftoverBranch(transport, repoDir, branch, start) !== 'empty') return keptFor('has_commits', 'its branch holds commits', branch);
    if (this.deps.runs.hasPullRequest(run.taskId, branch)) return keptFor('has_pull_request', 'a pull request of its branch is on record', branch);
    // Looked at last, with nothing awaited before the write: a run a person started meanwhile has the folder.
    if (!this.isLatest(run) || this.isUnderWay(run)) return keptFor('unconfirmed', 'another run has taken the place of this one');
    // Only a branch the hub named for this thread goes with the folder.
    const own = target.branches.work === '' && branch.startsWith(`task/${taskResourceName(run.taskId)}-`)
      && !this.deps.runs.branchOfAnotherTask(run.taskId, branch);
    this.deps.fires.setCleanupRemoving(fire.id, path, own ? branch : null);
    return null;
  }

  private async commitOfBase(transport: IServerTransport, dir: string, base: string): Promise<string | null> {
    const found = await baseBranchRef(transport, dir, base);
    if (found === null) return null;
    const commit = await runGit(transport, dir, ['rev-parse', '--verify', '--quiet', `${found.ref}^{commit}`]);
    return commit.exitCode === 0 ? commit.stdout.trim() : null;
  }

  /** The folder is gone: the branch goes with it when it is one to drop, and the runs no longer point at the folder. */
  private async removed(fireId: number, run: RunRef, transport: IServerTransport, repoDir: string, path: string): Promise<void> {
    const branch = this.deps.fires.find(fireId)?.cleanup?.branch ?? null;
    const start = this.deps.runs.worktreeBaseCommit(run.runId);
    if (branch !== null && start !== null) {
      await dropIfEmpty(transport, repoDir, branch, start)
        .catch((err: unknown) => this.deps.warn(`[automations] branch ${branch} of fire ${fireId} was left: ${messageOf(err)}`));
    }
    this.deps.automations.transaction(() => {
      this.deps.runs.forgetWorktree(run.taskId, path);
      this.deps.fires.setCleanupRemoved(fireId);
    });
  }

  private async kept(fire: AutomationFire, run: RunRef, result: KeptWorktree): Promise<void> {
    if (!this.isLatest(run)) return this.deps.fires.dropCleanup(fire.id);
    // A removal git began and gave up leaves a folder that is no worktree any more.
    if (this.deps.fires.find(fire.id)?.cleanup?.state === 'removing' && !await this.isWorktree(run, result.path)) {
      return this.deps.fires.setCleanupKept(fire.id, 'partly_removed', result.path);
    }
    if (PASSING.has(result.code) && this.deps.now() - Date.parse(fire.cleanup!.since) < TRY_FOR_MS) {
      return this.deps.fires.setCleanupPending(fire.id);
    }
    this.deps.fires.setCleanupKept(fire.id, result.code, result.detail);
  }

  /** The transport of the server the run was started on; null when it is not registered any more. */
  private transportOf(run: RunRef): IServerTransport | null {
    const name = this.deps.store.snapshot(run)?.target.server.name;
    const server = name ? this.deps.serverRepo.findByName(name) : null;
    return server ? this.deps.transportFactory.getTransport(server) : null;
  }

  private async isWorktree(run: RunRef, path: string): Promise<boolean> {
    const transport = this.transportOf(run);
    if (!transport) return false;
    const api = hostPathFor(transport.files().platform);
    const entries = await this.deps.worktreeServiceFactory.create(transport).list(api.dirname(api.dirname(path)));
    return entries.some((entry) => api.samePath(entry.path, path));
  }

  /**
   * The hub went away while the folder was being removed. A folder that is there may be part of one, and is not touched;
   * one that is gone has its registration and branch tidied as the removal would have.
   */
  private async afterCutOff(fire: AutomationFire, run: RunRef): Promise<void> {
    const path = fire.cleanup!.path!;
    const transport = this.transportOf(run);
    if (!transport) return;
    await putBackAside(transport.files(), path);
    if (await transport.files().stat(path) !== null) {
      this.deps.fires.setCleanupKept(fire.id, 'partly_removed', path);
    } else {
      const api = hostPathFor(transport.files().platform);
      const repoDir = api.dirname(api.dirname(path));
      await this.deps.worktreeServiceFactory.create(transport).forgetMissing(repoDir, path);
      await this.removed(fire.id, run, transport, repoDir, path);
    }
    this.tell(fire.automationId);
  }

  /** The automation's thread shows its fires: its screens read again. */
  private tell(automationId: number): void {
    const automation = this.deps.automations.find(automationId);
    if (automation) this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: automation.threadId } });
  }
}
