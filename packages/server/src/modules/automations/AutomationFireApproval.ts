// A person's answer to a fire of an issue. It is bound to what they were shown: the fire's `rev` and the hash of its copy.
import type { Principal } from '../../shared/auth/Principal';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import type { ThreadArchiveService } from '../threads/ThreadArchiveService';
import { AutomationError, type Automation, type AutomationAudit } from './Automation';
import { hashFireInput, type AutomationFire } from './AutomationFire';
import type { AutomationFireRunner } from './AutomationFireRunner';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

export interface AutomationFireApprovalDeps {
  fires: Pick<SqliteAutomationFireRepository, 'transaction' | 'find' | 'decide'>;
  automations: Pick<SqliteAutomationRepository, 'find' | 'approvalNo'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  threadArchive: Pick<ThreadArchiveService, 'isArchiving'>;
  runner: Pick<AutomationFireRunner, 'isHeld' | 'recover'>;
  auditLog: AutomationAudit;
  notificationBus: Pick<NotificationBus, 'emit'>;
}

/** What is asked of a fire now: it changes when its copy is replaced. */
export const fireRevision = (fire: AutomationFire): string => `${fire.rev}:${hashFireInput(fire.input)}`;

export interface FireDecision {
  rev: string;
  decision: 'start' | 'decline';
  answerId: string;
  actor: Principal;
}

export class AutomationFireApproval {
  constructor(private readonly deps: AutomationFireApprovalDeps) {}

  /** Returns once the answer is written; a fire to be started is taken up on its own. */
  decide(fireId: number, { rev, decision, answerId, actor }: FireDecision): void {
    const decided = this.deps.fires.transaction(() => {
      const fire = this.deps.fires.find(fireId);
      if (!fire) throw new AutomationError(404, 'fire_not_found', `There is no fire ${fireId}`);
      if (fire.answerId === answerId) return null;
      if (fire.state !== 'waiting_approval') throw new AutomationError(409, 'already_answered', 'The fire does not wait for an answer any more');
      const automation = this.deps.automations.find(fire.automationId)!;
      if (fireRevision(fire) !== rev || !this.stillAsked(fire, automation)) {
        throw new AutomationError(409, 'changed', 'The fire has changed since it was read');
      }
      this.deps.fires.decide(fireId, decision, answerId);
      return { fire, automation };
    });
    if (!decided) return;
    this.record(decided.fire, decided.automation, decision, actor);
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: decided.automation.threadId } });
    if (decision === 'start') void this.deps.runner.recover();
  }

  private stillAsked(fire: AutomationFire, automation: Automation): boolean {
    return automation.enabled && automation.rev === fire.automationRev
      && this.deps.automations.approvalNo(automation.id) === fire.approvalNo
      && this.deps.threads.find(automation.threadId)?.archivedAt === null
      && !this.deps.runner.isHeld(automation.id) && !this.deps.threadArchive.isArchiving(automation.threadId);
  }

  /** Who answered, and about which issue: never its text. A failed write does not undo the answer. */
  private record(fire: AutomationFire, automation: Automation, decision: FireDecision['decision'], actor: Principal): void {
    const event = decision === 'start' ? 'automation.fire_approved' : 'automation.fire_declined';
    const detail = { automationId: automation.id, name: automation.name, fireId: fire.id, issue: fire.input.issue!.number };
    try {
      this.deps.auditLog.record({ actorClass: actor.class, actorId: actor.id ?? null, event, detail });
    } catch (err) {
      console.warn(`[automations] ${event} of fire ${fire.id} was not recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
