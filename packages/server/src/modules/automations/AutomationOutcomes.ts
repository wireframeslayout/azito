import type { NotificationBus } from '../notifications/NotificationBus';
import { auditAutomation, type Automation, type AutomationAudit, type PausedReason } from './Automation';
import type { AutomationFire } from './AutomationFire';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

/** How many failures in a row turn an automation off. */
const FAILURES_TO_PAUSE = 3;

export interface AutomationOutcomesDeps {
  automations: Pick<SqliteAutomationRepository, 'transaction' | 'find' | 'approvalNo' | 'pause' | 'countFailure' | 'resetFailures'>;
  auditLog: AutomationAudit;
  notificationBus: Pick<NotificationBus, 'emit'>;
}

/** `neither` is what a person did, what was skipped and what waited in vain for room: it says nothing of the automation. */
export type FireResult = 'failure' | 'success' | 'neither';

/**
 * What an automation makes of how its fires end. Each is taken in with the change of the fire's state, so that an end
 * seen twice counts once. Only a fire of the clock made under the settings and the approval that are on counts.
 */
export class AutomationOutcomes {
  constructor(private readonly deps: AutomationOutcomesDeps) {}

  /** `write` ends the fire, and answers whether it did. */
  record(fire: AutomationFire, result: FireResult, write: () => boolean): void {
    const paused = this.deps.automations.transaction(() => {
      if (!write() || fire.kind !== 'due' || result === 'neither') return null;
      const automation = this.deps.automations.find(fire.automationId);
      if (!automation?.enabled || automation.rev !== fire.automationRev || this.deps.automations.approvalNo(automation.id) !== fire.approvalNo) {
        return null;
      }
      if (result === 'success') {
        this.deps.automations.resetFailures(automation.id);
        return null;
      }
      const failures = this.deps.automations.countFailure(automation.id);
      return failures >= FAILURES_TO_PAUSE && this.deps.automations.pause(automation.id, 'failures') ? automation : null;
    });
    if (paused) this.tell(paused, 'failures');
  }

  /** What would run is not what was approved: the fire is skipped and the automation turned off. */
  changed(fire: AutomationFire, write: () => boolean): void {
    const paused = this.deps.automations.transaction(() => {
      if (!write()) return null;
      const automation = this.deps.automations.find(fire.automationId);
      return automation && this.deps.automations.pause(automation.id, 'changed') ? automation : null;
    });
    if (paused) this.tell(paused, 'changed');
  }

  private tell(automation: Automation, reason: PausedReason): void {
    auditAutomation(this.deps.auditLog, { class: 'runtime' }, 'automation.paused', automation);
    const { id, threadId, projectId } = automation;
    this.deps.notificationBus.emit({ type: 'automation:paused', payload: { automationId: id, threadId, projectId, reason } });
  }
}
