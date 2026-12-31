// The record of a scheduled time that has passed: the clock makes it, and so does turning on again.
import { randomUUID } from 'crypto';
import { dueTime } from './dueTime';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

export interface RecordDueTimeDeps {
  automations: Pick<SqliteAutomationRepository, 'find' | 'nextAt' | 'setNextAt' | 'approvalNo'>;
  fires: Pick<SqliteAutomationFireRepository, 'markSeen' | 'nextNumber' | 'insertDue' | 'setSkipped'>;
}

export interface RecordedTime {
  threadId: number;
  /** Whether the fire is left to be started. */
  toStart: boolean;
}

/**
 * Records the fire of a time that has passed and moves the time waited for, so that a time is taken once. With
 * `skippedAs` the fire is never started. Null when there is no time to record. Called inside a transaction.
 */
export function recordDueTime(id: number, now: Date, skippedAs: string | null, { automations, fires }: RecordDueTimeDeps): RecordedTime | null {
  const automation = automations.find(id);
  if (!automation?.enabled || automation.trigger.kind !== 'schedule') return null;
  // Issues are chosen once they have been read, which is `AutomationIssueWatch`'s. A time passed over is recorded here too.
  if (automation.target.kind === 'issues' && skippedAs === null) return null;
  const waitingFor = automations.nextAt(id);
  if (waitingFor === null) throw new Error(`Automation ${id} is on and waits for no time`);
  const found = dueTime(automation.trigger, new Date(waitingFor), now);
  if (!found) return null;
  automations.setNextAt(id, found.nextAt.toISOString());
  if (!found.due) return null;

  const dueAt = found.due.at.toISOString();
  const sourceKey = `at:${dueAt}`;
  if (!fires.markSeen(id, sourceKey)) return null;
  const { target } = automation;
  const number = fires.nextNumber(id);
  const fire = fires.insertDue({
    automationId: id,
    number,
    automationRev: automation.rev,
    approvalNo: automations.approvalNo(id),
    dueAt,
    input: { title: `${automation.name} #${number}`, request: target.kind === 'fixed' ? target.request : '', author: null, fetchedAt: now.toISOString() },
    startRequestId: randomUUID(),
  }, sourceKey);
  const skipped = found.due.missed ? 'hub_was_stopped' : skippedAs;
  if (skipped !== null) fires.setSkipped(fire.id, skipped);
  return { threadId: automation.threadId, toStart: skipped === null };
}
