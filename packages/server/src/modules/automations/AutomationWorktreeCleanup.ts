// The worktree of a fire that ended with its run done is removed when nothing would be lost with it. This says when, and
// keeps the record of it; the removal itself is the one every run worktree goes through.
import { hostPathFor } from '@azito/shared';
import { mapWithConcurrency } from '../../shared/utils/mapWithConcurrency';
import { keptFor, type KeptReason } from '../git/keptReason';
import { dropIfEmpty, leftoverBranch } from '../git/leftoverBranch';
import { baseBranchRef } from '../git/namedBranchRef';
import { runGit } from '../git/runGit';
import { lookForFolder, seeFolder } from '../git/waitUntilFree';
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
/** How long what was seen of an automation's folders stands before they are looked for again. */
const LOOK_AGAIN_MS = 30_000;
/** How long the deletion of an automation waits for a removal of one of its folders. */
const SETTLE_WAIT_MS = 5_000;
/** The reasons a folder is kept for that may since have stopped being so. */
const LOOKED_AT_AGAIN: ReadonlySet<KeptReason['code']> = new Set(['partly_removed', 'moved_aside']);

type Folder = { serverName: string | null; path: string };
const keyOf = ({ serverName, path }: Folder): string => `${serverName}\0${path}`;

export interface AutomationWorktreeCleanupDeps {
  fires: SqliteAutomationFireRepository;
  automations: Pick<SqliteAutomationRepository, 'find' | 'transaction'>;
  worktrees: Pick<TaskCleanupService, 'removeStepsWorktreeWhenDue'>;
  runs: Pick<SqliteRunRepository, 'latest' | 'worktreeStart' | 'hasPullRequest' | 'branchOfAnotherTask' | 'forgetWorktree'>;
  store: Pick<SqliteStepsRunStore, 'isActive' | 'snapshot'>;
  rows: Pick<SqliteRunStepRepository, 'stopPending'>;
  steps: Pick<StepRunner, 'letGoFinished'>;
  gate: Pick<ThreadGate, 'assertProjectOpen'>;
  /** Whether the automation is being changed or removed: none of its folders is begun on meanwhile. */
  isHeld(automationId: number): boolean;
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
  /** The folders seen to be gone, and when those of each automation were last looked for. */
  private readonly gone = new Set<string>();
  private readonly lookedAt = new Map<number, number>();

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

  /**
   * Waits a short while for a worktree of the automation being looked at. False when it still is: a removal may take long,
   * and its record must not go while it does.
   */
  async settled(automationId: number): Promise<boolean> {
    if (this.current?.automationId !== automationId) return true;
    let timer: NodeJS.Timeout | undefined;
    const done = await Promise.race([
      this.current.done.then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), SETTLE_WAIT_MS); }),
    ]);
    clearTimeout(timer);
    return done;
  }

  close(): void {
    this.closed = true;
  }

  /**
   * How many folders of fires that are over are not seen to be gone. Answered at once from what was seen before, and one
   * never looked at counts: the screen is told when a look, made in the background, finds otherwise.
   */
  worktreesLeft(automationId: number): number {
    const folders = this.deps.fires.worktreesOfEndedFires(automationId);
    if (this.deps.now() - (this.lookedAt.get(automationId) ?? -Infinity) >= LOOK_AGAIN_MS) {
      this.lookedAt.set(automationId, this.deps.now());
      void this.lookForFolders(automationId, folders)
        .catch((err: unknown) => this.deps.warn(`[automations] the folders of automation ${automationId} were not looked for: ${messageOf(err)}`));
    }
    return folders.filter((folder) => !this.gone.has(keyOf(folder))).length;
  }

  private async lookForFolders(automationId: number, folders: Folder[]): Promise<void> {
    let changed = false;
    await mapWithConcurrency(folders, FOLDERS_AT_ONCE, async (folder) => {
      const isGone = await this.isSeenGone(folder);
      if (isGone === this.gone.has(keyOf(folder))) return;
      if (isGone) this.gone.add(keyOf(folder));
      else this.gone.delete(keyOf(folder));
      changed = true;
    });
    if (changed && !this.closed) this.tell(automationId);
  }

  private async isSeenGone({ serverName, path }: Folder): Promise<boolean> {
    const server = serverName === null ? null : this.deps.serverRepo.findByName(serverName);
    if (!server) return false;
    try {
      return (await seeFolder(this.deps.transportFactory.getTransport(server).files(), path)).state === 'gone';
    } catch {
      // Not seen to be gone.
      return false;
    }
  }

  private async take(fireId: number): Promise<void> {
    if (this.closed) return;
    const fire = this.deps.fires.find(fireId);
    const cleanup = fire?.cleanup;
    if (!fire || !cleanup || cleanup.state === 'removed' || (cleanup.state === 'kept' && !LOOKED_AT_AGAIN.has(cleanup.code!))) return;
    if (this.deps.isHeld(fire.automationId)) return;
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
    if (fire.cleanup!.state === 'kept') return this.lookAgain(fire, run);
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
    const { commit: start, madeBranch } = this.deps.runs.worktreeStart(run.runId);
    const target = this.deps.store.snapshot(run)?.target;
    if (start === null || !target?.branches.base) return keptFor('check_failed', 'what it started from is not on record', 'no start commit');
    const { base } = target.branches;
    // The base may have gone on meanwhile. Gone, or made again without the commit the run started at, it says nothing.
    const tip = await this.commitOfBase(transport, repoDir, base);
    if (tip === null || (await runGit(transport, repoDir, ['merge-base', '--is-ancestor', start, tip])).exitCode !== 0) {
      return keptFor('check_failed', `the commit the run started at is not in ${base} any more`, base);
    }
    // What the base holds now is not the run's own: a step that took the base in made no commit.
    if (await leftoverBranch(transport, repoDir, branch, tip) !== 'empty') return keptFor('has_commits', 'its branch holds commits', branch);
    if (this.deps.runs.hasPullRequest(run.taskId, branch)) return keptFor('has_pull_request', 'a pull request of its branch is on record', branch);
    // Looked at last, with nothing awaited before the write: a run a person started meanwhile has the folder.
    if (!this.isLatest(run) || this.isUnderWay(run)) return keptFor('unconfirmed', 'another run has taken the place of this one');
    // Only a branch the hub named and made for this run goes with the folder: one that was there already may be a person's.
    const own = target.branches.work === '' && madeBranch && !this.deps.runs.branchOfAnotherTask(run.taskId, branch);
    this.deps.fires.setCleanupRemoving(fire.id, path, own ? branch : null);
    return null;
  }

  private async commitOfBase(transport: IServerTransport, dir: string, base: string): Promise<string | null> {
    const found = await baseBranchRef(transport, dir, base);
    if (found === null) return null;
    const commit = await runGit(transport, dir, ['rev-parse', '--verify', '--quiet', `${found.ref}^{commit}`]);
    return commit.exitCode === 0 ? commit.stdout.trim() : null;
  }

  /**
   * The folder was removed: the branch goes with it when it is one to drop, and the runs no longer point at the folder.
   * It is said to be removed only when it is seen not to be there right before that is written.
   */
  private async removed(fireId: number, run: RunRef, transport: IServerTransport, repoDir: string, path: string): Promise<void> {
    const branch = this.deps.fires.find(fireId)?.cleanup?.branch ?? null;
    if (branch !== null) {
      await this.dropBranch(run, transport, repoDir, branch)
        .catch((err: unknown) => this.deps.warn(`[automations] branch ${branch} of fire ${fireId} was left: ${messageOf(err)}`));
    }
    const found = await lookForFolder(transport.files(), path);
    if (found.state === 'aside') return this.deps.fires.setCleanupKept(fireId, 'moved_aside', found.aside, path);
    if (found.state === 'there') return this.deps.fires.setCleanupKept(fireId, 'unconfirmed', path, path);
    this.deps.automations.transaction(() => {
      this.deps.runs.forgetWorktree(run.taskId, path);
      this.deps.fires.setCleanupRemoved(fireId);
    });
  }

  /** Dropped when the base holds all of it; a base that cannot be read leaves it. */
  private async dropBranch(run: RunRef, transport: IServerTransport, repoDir: string, branch: string): Promise<void> {
    const base = this.deps.store.snapshot(run)?.target.branches.base;
    const tip = base ? await this.commitOfBase(transport, repoDir, base) : null;
    if (tip !== null) await dropIfEmpty(transport, repoDir, branch, tip);
  }

  private async kept(fire: AutomationFire, run: RunRef, result: KeptWorktree): Promise<void> {
    if (!this.isLatest(run)) return this.deps.fires.dropCleanup(fire.id);
    // git was asked to remove it, and failed or was cut off: what is left is judged by what is there.
    const begun = this.deps.fires.find(fire.id)?.cleanup?.state === 'removing';
    if (begun && (result.code === 'git_refused' || result.code === 'check_failed')) {
      const transport = this.transportOf(run);
      const found = transport && await lookForFolder(transport.files(), result.path);
      if (transport && found?.state === 'gone') return this.finishGone(fire.id, run, transport, result.path);
      if (found?.state === 'aside') return this.deps.fires.setCleanupKept(fire.id, 'moved_aside', found.aside, result.path);
      if (!transport || !await this.isWhole(transport, result.path)) {
        return this.deps.fires.setCleanupKept(fire.id, 'partly_removed', result.path, result.path);
      }
    }
    if (PASSING.has(result.code) && this.deps.now() - Date.parse(fire.cleanup!.since) < TRY_FOR_MS) {
      return this.deps.fires.setCleanupPending(fire.id);
    }
    this.deps.fires.setCleanupKept(fire.id, result.code, result.detail, result.path);
  }

  /** The transport of the server the run was started on; null when it is not registered any more. */
  private transportOf(run: RunRef): IServerTransport | null {
    const name = this.deps.store.snapshot(run)?.target.server.name;
    const server = name ? this.deps.serverRepo.findByName(name) : null;
    return server ? this.deps.transportFactory.getTransport(server) : null;
  }

  /** Whether the worktree still has its `.git` and every file it tracks. */
  private async isWhole(transport: IServerTransport, path: string): Promise<boolean> {
    const api = hostPathFor(transport.files().platform);
    if (await transport.files().stat(api.join(path, '.git'), { followLinks: false }) === null) return false;
    const deleted = await runGit(transport, path, ['ls-files', '--deleted', '-z']);
    return deleted.exitCode === 0 && deleted.stdout === '';
  }

  /** The folder is not there: what git still has of it is tidied, and it is written down as removed. */
  private async finishGone(fireId: number, run: RunRef, transport: IServerTransport, path: string): Promise<void> {
    const api = hostPathFor(transport.files().platform);
    const repoDir = api.dirname(api.dirname(path));
    if (await this.deps.worktreeServiceFactory.create(transport).forgetMissing(repoDir, path) === 'present') {
      return this.deps.fires.setCleanupKept(fireId, 'unconfirmed', path, path);
    }
    await this.removed(fireId, run, transport, repoDir, path);
  }

  /**
   * The hub went away while the folder was being removed, or while that was still being decided. A whole worktree is
   * judged anew; part of one is not touched; one that is gone has its registration and branch tidied as the removal would
   * have.
   */
  private async afterCutOff(fire: AutomationFire, run: RunRef): Promise<void> {
    // A run started since has the folder: nothing is said of it.
    if (!this.isLatest(run)) return this.deps.fires.dropCleanup(fire.id);
    const path = fire.cleanup!.path!;
    const transport = this.transportOf(run);
    if (!transport) return;
    const found = await lookForFolder(transport.files(), path);
    if (found.state === 'gone') await this.finishGone(fire.id, run, transport, path);
    else if (found.state === 'aside') this.deps.fires.setCleanupKept(fire.id, 'moved_aside', found.aside, path);
    else if (await this.isWhole(transport, path)) this.deps.fires.setCleanupPending(fire.id);
    else this.deps.fires.setCleanupKept(fire.id, 'partly_removed', path, path);
    this.tell(fire.automationId);
  }

  /**
   * One kept as partly removed or moved aside: a git that outlived the hub, or a person, may since have removed what was
   * left or put it back.
   */
  private async lookAgain(fire: AutomationFire, run: RunRef): Promise<void> {
    // A run started since has the folder: nothing is said of it any more.
    if (!this.isLatest(run)) {
      this.deps.fires.dropCleanup(fire.id);
      return this.tell(fire.automationId);
    }
    const { path, code } = fire.cleanup!;
    const transport = this.transportOf(run);
    if (!transport) return;
    const found = await lookForFolder(transport.files(), path!);
    if (found.state === 'gone') await this.finishGone(fire.id, run, transport, path!);
    // Put back whole: it is judged as one that is yet to be looked at.
    else if (found.state === 'there' && code === 'moved_aside') this.deps.fires.setCleanupPending(fire.id);
    else return;
    this.tell(fire.automationId);
  }

  /** The automation's thread shows its fires: its screens read again. */
  private tell(automationId: number): void {
    const automation = this.deps.automations.find(automationId);
    if (automation) this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: automation.threadId } });
  }
}
