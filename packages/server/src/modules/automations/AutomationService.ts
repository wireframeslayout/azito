import type { AutomationCreate, AutomationTarget, AutomationTrigger, AutomationUpdate, AutomationView } from '@azito/contract';
import type { Principal } from '../../shared/auth/Principal';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import type { ThreadGate } from '../threads/ThreadGate';
import {
  auditAutomation, AutomationError, automationNotFound, automationView,
  type Automation, type AutomationAudit, type AutomationSettings,
} from './Automation';
import { checkSettings, type CheckedSettings, type SettingsCheckDeps } from './checkSettings';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

export interface AutomationServiceDeps extends SettingsCheckDeps {
  repo: SqliteAutomationRepository;
  threads: Pick<SqliteThreadRepository, 'find' | 'create' | 'keepWithoutConversations'>;
  gate: Pick<ThreadGate, 'assertProjectOpen'>;
  auditLog: AutomationAudit;
  notificationBus: Pick<NotificationBus, 'emit'>;
}

/** Each entry once, in one order, so that the order something was picked in changes nothing. */
const unique = <T extends string | number>(values: T[]): T[] => [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

function normalizedTrigger(trigger: AutomationTrigger): AutomationTrigger {
  if (trigger.kind !== 'schedule') return trigger;
  const { days } = trigger;
  return { ...trigger, days: Array.isArray(days) ? unique(days) : days, times: unique(trigger.times) };
}

function normalizedTarget(target: AutomationTarget): AutomationTarget {
  if (target.kind === 'fixed') return { kind: 'fixed', request: target.request.trim() };
  return {
    ...target,
    labels: unique(target.labels.map((label) => label.trim())),
    allowedAuthors: unique(target.allowedAuthors.map((author) => author.trim())),
  };
}

/** The request as it is kept: the contract has checked it and changed nothing. */
function normalized(body: AutomationCreate | AutomationUpdate): CheckedSettings & Pick<AutomationSettings, 'name' | 'defaultProfile' | 'serverName'> {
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

/** Makes, changes and removes automations. Nothing is started by one yet. */
export class AutomationService {
  constructor(private readonly deps: AutomationServiceDeps) {}

  list(filter: { projectId?: number; threadId?: number }): AutomationView[] {
    const now = new Date();
    return this.deps.repo.list(filter).map((automation) => automationView(automation, now));
  }

  get(id: number): AutomationView {
    return automationView(this.require(id), new Date());
  }

  async create(body: AutomationCreate, actor: Principal): Promise<AutomationView> {
    const { projectId } = body;
    if (!this.deps.projectRepo.findById(projectId)) throw new AutomationError(404, 'project_not_found', `Project ${projectId} does not exist`);
    const checked = normalized(body);
    await this.assertSettings(projectId, checked);
    const settings = { ...checked, maxParallel: body.maxParallel ?? this.defaultMaxParallel(checked.workflow, projectId) };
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
    await this.assertSettings(current.projectId, checked);
    // Looked at again where it is written: another screen may have saved while the settings were checked.
    if (!this.deps.repo.update(id, body.rev, { ...checked, maxParallel: body.maxParallel })) throw this.conflict(this.require(id));
    const automation = this.require(id);
    auditAutomation(this.deps.auditLog, actor, 'automation.updated', automation);
    return automationView(automation, new Date());
  }

  delete(id: number, actor: Principal): void {
    const automation = this.require(id);
    this.deps.repo.delete(id);
    auditAutomation(this.deps.auditLog, actor, 'automation.deleted', automation);
  }

  enable(id: number): never {
    this.require(id);
    throw new AutomationError(409, 'automations_not_available', 'This version does not turn automations on yet');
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
    const fields = await checkSettings(projectId, settings, this.deps);
    if (fields.length > 0) throw new AutomationError(400, 'invalid_automation', fields.map((found) => `${found.field}: ${found.message}`).join('; '), { fields });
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
