import type {
  AutomationCreate, AutomationFireView, AutomationPreviewView, AutomationTarget, AutomationTrigger, AutomationUpdate, AutomationView,
} from '@azito/contract';
import type { Principal } from '../../shared/auth/Principal';
import type { GitProviderService } from '../git/providers/GitProviderService';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import type { ThreadGate } from '../threads/ThreadGate';
import {
  auditAutomation, AutomationError, automationNotFound, automationView,
  type Automation, type AutomationAudit, type FieldProblem,
} from './Automation';
import { fireView, type AutomationFire } from './AutomationFire';
import type { AutomationFireRunner } from './AutomationFireRunner';
import type { ApprovedView, AutomationPreview } from './AutomationPreview';
import { checkSettings, type CheckedSettings, type SettingsCheckDeps } from './checkSettings';
import { resolveAuthors } from './issues/allowedAuthors';
import type { IssueBaseline } from './issues/enableBaseline';
import { baselineTargetOf } from './issues/issueInput';
import type { SqliteAutomationIssueRepository } from './issues/SqliteAutomationIssueRepository';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import { isTimeZone, nextRunAt } from './nextRunAt';
import { READ_REQUEST_MS, readFailure } from './issues/readOpenIssues';
import type { AutomationWorktreeCleanup } from './AutomationWorktreeCleanup';
import { recordDueTime } from './recordDueTime';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

export interface AutomationServiceDeps extends SettingsCheckDeps {
  gitProvider: Pick<GitProviderService, 'isPublicRepository' | 'getUserByLogin'>;
  repo: SqliteAutomationRepository;
  fires: Pick<SqliteAutomationFireRepository,
    'find' | 'page' | 'markSeen' | 'nextNumber' | 'insertDue' | 'setSkipped' | 'unstartedDue' | 'cancelUnstartedDue' | 'adoptWaiting'>;
  runner: Pick<AutomationFireRunner, 'locked' | 'hold' | 'atWork' | 'runOf' | 'callOff' | 'stopAndSettle' | 'discard'>;
  issues: Pick<SqliteAutomationIssueRepository, 'baselineTarget' | 'writeBaseline'>;
  cleanup: Pick<AutomationWorktreeCleanup, 'settled' | 'worktreesLeft'>;
  baseline: Pick<IssueBaseline, 'keys'>;
  threads: Pick<SqliteThreadRepository, 'find' | 'create' | 'keepWithoutConversations'>;
  gate: Pick<ThreadGate, 'assertProjectOpen'>;
  auditLog: AutomationAudit;
  notificationBus: Pick<NotificationBus, 'emit'>;
  preview: Pick<AutomationPreview, 'show'>;
  now(): number;
}

/** What is kept of an approval is shown again later: beyond this it is not one a person can have read. */
const APPROVED_MAX_BYTES = 2 * 1024 * 1024;

/** Each entry once, in one order, so that the order something was picked in changes nothing. */
const unique = <T extends string | number>(values: T[]): T[] => [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

function normalizedTrigger(trigger: AutomationTrigger): AutomationTrigger {
  if (trigger.kind !== 'schedule') return trigger;
  const { days } = trigger;
  return { ...trigger, days: Array.isArray(days) ? unique(days) : days, times: unique(trigger.times) };
}

type TargetBody = AutomationCreate['target'];

function normalizedTarget(target: TargetBody): TargetBody {
  if (target.kind === 'fixed') return { kind: 'fixed', request: target.request.trim() };
  return { ...target, labels: unique(target.labels.map((label) => label.trim())) };
}

/** The request as it is kept, but the authors to look up: the contract has checked it and changed nothing. */
function normalized(body: AutomationCreate | AutomationUpdate) {
  return {
    name: body.name.trim(),
    workflow: body.workflow,
    defaultProfile: body.defaultProfile,
    serverName: body.serverName ?? null,
    baseBranch: body.baseBranch ?? null,
    trigger: normalizedTrigger(body.trigger),
    target: normalizedTarget(body.target),
  };
}

function approvedView({ workflow, steps, target, issueRepository, contents }: AutomationPreviewView): string {
  const view: ApprovedView = { workflow, steps, target, issueRepository, contents };
  const written = JSON.stringify(view);
  if (Buffer.byteLength(written, 'utf8') > APPROVED_MAX_BYTES) {
    throw new AutomationError(409, 'approval_too_large', 'What the automation would run is too large to be approved: shorten its skills and modules');
  }
  return written;
}

/** Makes, changes, turns on and off and removes automations, and reads and cancels their fires. */
export class AutomationService {
  constructor(private readonly deps: AutomationServiceDeps) {}

  list(filter: { projectId?: number; threadId?: number }): AutomationView[] {
    const now = new Date();
    return this.deps.repo.list(filter).map((automation) => automationView(automation, now));
  }

  get(id: number): AutomationView {
    return automationView(this.require(id), new Date());
  }

  /** The coming three times, for a form to show. */
  nextRuns(trigger: Extract<AutomationTrigger, { kind: 'schedule' }>): string[] {
    if (!isTimeZone(trigger.timeZone)) {
      throw new AutomationError(400, 'unknown_time_zone', `Unknown time zone: ${trigger.timeZone}`);
    }
    const times: string[] = [];
    for (let after = new Date(this.deps.now()); times.length < 3;) {
      after = nextRunAt(trigger, after);
      times.push(after.toISOString());
    }
    return times;
  }

  /** Null when the provider does not say: saving asks again. */
  async isRepositoryPublic(projectId: number, repositoryId: number): Promise<boolean | null> {
    const registered = this.deps.projectRepo.findById(projectId)?.repositories.some((repo) => repo.id === repositoryId);
    const repository = registered ? this.deps.projectRepo.findRepositoryById(repositoryId) : null;
    if (!repository) throw new AutomationError(404, 'repository_not_found', 'The repository is not one of the project');
    try {
      return await this.deps.gitProvider.isPublicRepository(repository, { signal: AbortSignal.timeout(READ_REQUEST_MS) });
    } catch (err) {
      console.warn(`[automations] whether repository ${repository.id} is public cannot be read (${readFailure(err)})`);
      return null;
    }
  }

  async create(body: AutomationCreate, actor: Principal): Promise<AutomationView> {
    const { projectId } = body;
    if (!this.deps.projectRepo.findById(projectId)) throw new AutomationError(404, 'project_not_found', `Project ${projectId} does not exist`);
    const checked = normalized(body);
    await this.assertSettings(projectId, checked);
    const target = await this.withAuthors(checked.target, null);
    const settings = { ...checked, target, maxParallel: body.maxParallel ?? this.defaultMaxParallel(checked.workflow, projectId) };
    const automation = this.deps.repo.transaction(() => {
      this.deps.gate.assertProjectOpen(projectId);
      const threadId = body.threadId === undefined
        ? this.deps.threads.create({ title: settings.name, projectId }).id
        : this.takeThread(body.threadId, projectId);
      return this.deps.repo.insert(threadId, projectId, settings);
    });
    auditAutomation(this.deps.auditLog, actor, 'automation.created', automation);
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: automation.threadId } });
    return automationView(automation, new Date());
  }

  async update(id: number, body: AutomationUpdate, actor: Principal): Promise<AutomationView> {
    const current = this.require(id);
    if (current.rev !== body.rev) throw this.conflict(current);
    const checked = normalized(body);
    // No run is made from here on by the settings being replaced, while the new ones are checked or the lock waited for.
    const release = this.deps.runner.hold(id);
    let automation: Automation;
    let calledOff: AutomationFire[];
    try {
      await this.assertSettings(current.projectId, checked);
      const target = await this.withAuthors(checked.target, current);
      [automation, calledOff] = await this.deps.runner.locked(id, async () => this.deps.repo.transaction(() => {
        // A fire with no run is of the settings being replaced: it does not stay until the next look at it.
        const unstarted = this.deps.fires.unstartedDue(id);
        this.deps.fires.cancelUnstartedDue(id, 'settings_changed');
        // Looked at again where it is written: another screen may have saved while the settings were checked.
        if (!this.deps.repo.update(id, body.rev, { ...checked, target, maxParallel: body.maxParallel })) throw this.conflict(this.require(id));
        return [this.require(id), unstarted] as const;
      }));
    } finally {
      release();
    }
    await this.deps.runner.discard(calledOff);
    auditAutomation(this.deps.auditLog, actor, 'automation.updated', automation);
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: automation.threadId } });
    return automationView(automation, new Date());
  }

  async delete(id: number, running: 'stop' | 'keep' | undefined, actor: Principal): Promise<void> {
    await this.onceOutOfTheWay(id, running, async (automation) => {
      this.deps.repo.delete(id);
      this.deleted(automation, actor);
    });
  }

  /** Deleting the thread of an automation deletes the automation: the same choice is asked for first. */
  async deleteThread(threadId: number, running: 'stop' | 'keep' | undefined, actor: Principal, remove: () => Promise<void>): Promise<void> {
    const [found] = this.deps.repo.list({ threadId });
    if (!found) return remove();
    await this.onceOutOfTheWay(found.id, running, async (automation) => {
      await remove();
      // A thread that was not deleted after all keeps its automation.
      if (!this.deps.repo.find(automation.id)) this.deleted(automation, actor);
    });
  }

  /** Its fires that waited for a person went with it: the lists of what waits are told to read again. */
  private deleted(automation: Automation, actor: Principal): void {
    auditAutomation(this.deps.auditLog, actor, 'automation.deleted', automation);
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: automation.threadId } });
  }

  /**
   * Runs `remove` in the automation's lock once nothing is in the way. With fires at work the caller says what becomes of
   * them: stopped first (nothing is removed while one is not seen to have stopped), or left to run. A fire with no run yet
   * never starts either way. The lock is let go of while a run is being stopped.
   */
  private async onceOutOfTheWay(
    id: number, running: 'stop' | 'keep' | undefined, remove: (automation: Automation) => Promise<void>,
  ): Promise<void> {
    const release = this.deps.runner.hold(id);
    try {
      await this.clearThenRemove(id, running, remove);
    } finally {
      release();
    }
  }

  private async clearThenRemove(
    id: number, running: 'stop' | 'keep' | undefined, remove: (automation: Automation) => Promise<void>,
  ): Promise<void> {
    for (;;) {
      const toStop = await this.deps.runner.locked(id, async () => {
        const automation = this.require(id);
        // Before anything is called off: the record of a removal under way must not go with the automation.
        if (!await this.deps.cleanup.settled(id)) {
          throw new AutomationError(409, 'worktree_cleanup_running', 'A working folder is being cleared away: wait a moment and delete again');
        }
        const atWork = this.deps.runner.atWork(id);
        if (atWork.length > 0 && running === undefined) {
          throw new AutomationError(409, 'automation_has_running', 'Runs of the automation are at work: stop them or keep them going', { fires: atWork.map(fireView) });
        }
        for (const fire of atWork) {
          if (running === 'stop' || this.deps.runner.runOf(fire) === null) await this.deps.runner.callOff(fire.id);
        }
        const left = running === 'stop' ? this.deps.runner.atWork(id) : [];
        if (left.length === 0) await remove(automation);
        return left;
      });
      if (toStop.length === 0) return;
      await Promise.all(toStop.map((fire) => this.deps.runner.stopAndSettle(fire)));
    }
  }

  fires(id: number, limit: number, before: number | null): { fires: AutomationFireView[]; nextBefore: number | null; worktreesLeft: number } {
    this.require(id);
    const worktreesLeft = this.deps.cleanup.worktreesLeft(id);
    // One more than asked for says whether there is a page after this one.
    const found = this.deps.fires.page(id, limit + 1, before);
    const page = found.slice(0, limit);
    return { fires: page.map(fireView), nextBefore: found.length > limit ? page[page.length - 1].id : null, worktreesLeft };
  }

  /** `seen`: the state the person was shown; in another, what they agreed to is not what would be done. */
  async cancelFire(id: number, fireId: number, actor: Principal, seen?: AutomationFireView['state']): Promise<AutomationFireView> {
    const fire = await this.deps.runner.locked(id, async () => {
      const automation = this.require(id);
      const now = this.deps.fires.find(fireId);
      if (now?.automationId !== id) {
        throw new AutomationError(404, 'fire_not_found', `Automation ${id} has no fire ${fireId}`);
      }
      if (seen !== undefined && now.state !== seen) {
        throw new AutomationError(409, 'fire_changed', `The fire is ${now.state} now, not ${seen}`, { fire: fireView(now) });
      }
      auditAutomation(this.deps.auditLog, actor, 'automation.fire_cancelled', automation);
      await this.deps.runner.callOff(fireId);
      return this.deps.fires.find(fireId)!;
    });
    // Outside the lock: a partner that takes long to stop holds up nothing else of the automation.
    await this.deps.runner.stopAndSettle(fire);
    const after = this.deps.fires.find(fireId);
    if (!after) throw automationNotFound(id);
    return fireView(after);
  }

  /**
   * Turns on what was shown: only while what would run now is still that, and nobody has turned it off since asked. The
   * issues open now are left out unless `includeExisting` is said.
   */
  async enable(id: number, fingerprint: string, includeExisting: boolean, actor: Principal): Promise<AutomationView> {
    const asked = this.require(id);
    const offNo = this.deps.repo.offNo(id);
    const baseline = await this.readBaseline(asked, includeExisting);
    return this.deps.runner.locked(id, async () => {
      const automation = this.require(id);
      const { trigger, target, projectId, rev } = automation;
      const current = await this.deps.preview.show(automation);
      // What was read for the baseline was read by the settings of `asked`.
      if (current.fingerprint !== fingerprint || rev !== asked.rev) throw this.changed(current);
      const view = approvedView(current);
      this.deps.gate.assertProjectOpen(projectId);
      const now = new Date(this.deps.now());
      this.deps.repo.transaction(() => {
        // A time that passed under the approval before is recorded, not run: the new one waits from now.
        recordDueTime(id, now, 'settings_changed', { automations: this.deps.repo, fires: this.deps.fires });
        const approved = this.deps.repo.approve(id, rev, offNo, {
          fingerprint, view, at: now.toISOString(),
          nextAt: trigger.kind === 'schedule' ? nextRunAt(trigger, now).toISOString() : null,
        });
        if (approved) {
          if (target.kind !== 'issues') return;
          this.deps.issues.writeBaseline(id, baselineTargetOf(target), baseline);
          this.deps.fires.adoptWaiting(id, this.deps.repo.approvalNo(id));
          return;
        }
        if (this.deps.repo.offNo(id) !== offNo) {
          throw new AutomationError(409, 'turned_off_meanwhile', 'The automation was turned off after this was asked for');
        }
        // The thread may have been put away while it was looked at.
        throw new AutomationError(409, 'thread_archived', 'The thread is archived: restore it first');
      });
      const enabled = this.require(id);
      auditAutomation(this.deps.auditLog, actor, 'automation.enabled', enabled);
      this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: enabled.threadId } });
      return automationView(enabled, now);
    });
  }

  /** The keys to leave out. Read before the lock is taken: no start or turning off waits for a provider. */
  private async readBaseline(automation: Automation, includeExisting: boolean): Promise<string[]> {
    const { target } = automation;
    if (target.kind !== 'issues') return [];
    // One that is on for the same target goes on: what it has not taken yet is not left out by being approved again.
    const goesOn = automation.enabled && this.deps.issues.baselineTarget(automation.id) === baselineTargetOf(target);
    return includeExisting || goesOn ? [] : this.deps.baseline.keys({ ...automation, target });
  }

  /**
   * Turns it off: nothing new starts, and a fire with no run never does. It is off at once, before anything under way is
   * waited for. Runs at work are left to go on unless `stop` is said; it stays off when one is then not seen to have
   * stopped.
   */
  async disable(id: number, running: 'stop' | 'keep', actor: Principal): Promise<AutomationView & { running: number }> {
    const automation = this.require(id);
    // Turning off cancels these at once (a trigger): what was made for them is put away below.
    const ofIssues = this.deps.fires.unstartedDue(id).filter((fire) => fire.input.issue);
    this.deps.repo.turnOff(id);
    auditAutomation(this.deps.auditLog, actor, 'automation.disabled', automation);
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: automation.threadId } });
    await this.deps.runner.discard(ofIssues);
    await this.onceOutOfTheWay(id, running, async () => undefined);
    return { ...this.get(id), running: this.deps.runner.atWork(id).length };
  }

  private changed(current: AutomationPreviewView): AutomationError {
    return new AutomationError(409, 'settings_changed', 'What would run is not what was shown', { current });
  }

  private require(id: number): Automation {
    const automation = this.deps.repo.find(id);
    if (!automation) throw automationNotFound(id);
    return automation;
  }

  private conflict(current: Automation): AutomationError {
    return new AutomationError(409, 'rev_conflict', 'The automation was changed meanwhile', { automation: automationView(current, new Date()) });
  }

  private async assertSettings(projectId: number, settings: CheckedSettings): Promise<void> {
    const { problems } = await checkSettings(projectId, settings, this.deps);
    if (problems.length > 0) throw this.invalid(problems);
  }

  private invalid(fields: FieldProblem[]): AutomationError {
    return new AutomationError(400, 'invalid_automation', fields.map((found) => `${found.field}: ${found.message}`).join('; '), { fields });
  }

  /** The target with its authors told by number. Called once the settings have been checked, outside any lock. */
  private async withAuthors(target: TargetBody, current: Automation | null): Promise<AutomationTarget> {
    if (target.kind === 'fixed') return target;
    if (target.allowedAuthors.length === 0) return { ...target, allowedAuthors: [] };
    const repository = this.deps.projectRepo.findRepositoryById(target.repositoryId)!;
    const kept = current?.target.kind === 'issues' ? current.target.allowedAuthors : [];
    const { authors, problems } = await resolveAuthors(repository, target.allowedAuthors, kept, this.deps.gitProvider);
    if (problems.length > 0) throw this.invalid(problems);
    return { ...target, allowedAuthors: authors };
  }

  private defaultMaxParallel(workflow: string, projectId: number): number {
    const lookup = this.deps.workflowLoader.get(workflow, projectId);
    if (lookup.kind !== 'found') throw new AutomationError(400, 'invalid_automation', `Workflow "${workflow}" cannot be read`);
    return Math.min(lookup.loaded.workflow.run.maxParallel, 3);
  }

  /** A thread the automation can be attached to. A run of it at work does not matter: the automation's runs are subthreads. */
  private takeThread(threadId: number, projectId: number): number {
    const thread = this.deps.threads.find(threadId);
    if (!thread) throw new AutomationError(404, 'thread_not_found', `Thread ${threadId} does not exist`);
    if (thread.parentId !== null) throw new AutomationError(400, 'thread_is_subthread', 'An automation cannot be on a subthread');
    if (thread.archivedAt !== null) throw new AutomationError(409, 'thread_archived', 'The thread is archived: restore it first');
    if (thread.projectId !== projectId) throw new AutomationError(400, 'project_mismatch', 'The thread is not of this project');
    if (this.deps.repo.list({ threadId }).length > 0) {
      throw new AutomationError(409, 'thread_has_automation', 'The thread already has an automation');
    }
    // Putting away its last chat must not turn the automation off with it.
    this.deps.threads.keepWithoutConversations(threadId);
    return threadId;
  }
}
