// The clock's part ends with the record of a fire; looking at it, starting and cancelling it are `AutomationFireRunner`'s.
import { randomUUID } from 'crypto';
import type { Clock } from '../held-answers/HeldAnswerService';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { Automation } from './Automation';
import type { AutomationFireRunner } from './AutomationFireRunner';
import { dueTime } from './dueTime';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

/** How long after one look the next one comes. */
export const SCHEDULE_EVERY_MS = 30_000;

export interface AutomationScheduleDeps {
  automations: Pick<SqliteAutomationRepository, 'transaction' | 'enabledIds' | 'find' | 'nextAt' | 'setNextAt'>;
  fires: Pick<SqliteAutomationFireRepository, 'markSeen' | 'nextNumber' | 'insertDue' | 'setSkipped'>;
  runner: Pick<AutomationFireRunner, 'locked' | 'recover'>;
  /** Whether the hub may not start anything now (an upgrade not confirmed yet, a rollback). */
  isBlocked(): boolean;
  notificationBus: Pick<NotificationBus, 'emit'>;
  clock: Clock;
  warn(message: string): void;
}

/**
 * Looks at the automations that are on and records a fire for a scheduled time that has passed. An automation whose lock
 * is held is waited for on its own: it holds up neither the others nor the next look, and is not asked for twice.
 */
export class AutomationSchedule {
  private timer: unknown = null;
  private readonly lookedAt = new Set<number>();
  private closed = false;
  private started = false;

  constructor(private readonly deps: AutomationScheduleDeps) {}

  start(): void {
    if (this.closed || this.started) return;
    this.started = true;
    this.tick();
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) this.deps.clock.clearTimeout(this.timer);
  }

  /** One look. Resolves when every automation it took up has been looked at. */
  async look(): Promise<void> {
    if (this.closed || this.deps.isBlocked()) return;
    const ids = this.deps.automations.enabledIds().filter((id) => !this.lookedAt.has(id));
    await Promise.all(ids.map((id) => this.takeUp(id)));
  }

  private tick(): void {
    this.look().catch((err) => this.deps.warn(`[automations] the schedules could not be looked at: ${messageOf(err)}`));
    this.timer = this.deps.clock.setTimeout(() => this.tick(), SCHEDULE_EVERY_MS);
  }

  private async takeUp(id: number): Promise<void> {
    this.lookedAt.add(id);
    try {
      const made = await this.deps.runner.locked(id, async () => this.record(id))
        // Let go of before the fires are taken up: that may wait for another automation's, which must not hold this one's next time.
        .finally(() => this.lookedAt.delete(id));
      if (made) await this.deps.runner.recover();
    } catch (err) {
      this.deps.warn(`[automations] the schedule of automation ${id} could not be looked at: ${messageOf(err)}`);
    }
  }

  /** Records the fire and moves the time waited for in one write, so that a time is taken once. True with a fire to start. */
  private record(id: number): boolean {
    if (this.closed || this.deps.isBlocked()) return false;
    const recorded = this.deps.automations.transaction(() => {
      const automation = this.deps.automations.find(id);
      if (!automation?.enabled || automation.trigger.kind !== 'schedule') return null;
      const waitingFor = this.deps.automations.nextAt(id);
      if (waitingFor === null) throw new Error(`Automation ${id} is on and waits for no time`);
      const found = dueTime(automation.trigger, new Date(waitingFor), new Date(this.deps.clock.now()));
      if (!found) return null;
      this.deps.automations.setNextAt(id, found.nextAt.toISOString());
      return found.due && this.insert(automation, found.due);
    });
    if (!recorded) return false;
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: recorded.threadId } });
    return !recorded.missed;
  }

  private insert(automation: Automation, { at, missed }: { at: Date; missed: boolean }): { threadId: number; missed: boolean } | null {
    const dueAt = at.toISOString();
    const sourceKey = `at:${dueAt}`;
    if (!this.deps.fires.markSeen(automation.id, sourceKey)) return null;
    const { target } = automation;
    if (target.kind !== 'fixed') throw new Error(`Automation ${automation.id} is on with a target a schedule cannot take`);
    const number = this.deps.fires.nextNumber(automation.id);
    const fire = this.deps.fires.insertDue({
      automationId: automation.id,
      number,
      automationRev: automation.rev,
      dueAt,
      input: { title: `${automation.name} #${number}`, request: target.request, author: null, fetchedAt: new Date(this.deps.clock.now()).toISOString() },
      startRequestId: randomUUID(),
    }, sourceKey);
    if (missed) this.deps.fires.setSkipped(fire.id, 'hub_was_stopped');
    return { threadId: automation.threadId, missed };
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
