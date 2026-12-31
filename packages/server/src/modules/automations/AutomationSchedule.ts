// The clock's part ends with the record of a fire; looking at it, starting and cancelling it are `AutomationFireRunner`'s.
import type { Clock } from '../held-answers/HeldAnswerService';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { AutomationFireRunner } from './AutomationFireRunner';
import { recordDueTime, type RecordDueTimeDeps } from './recordDueTime';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

/** How long after one look the next one comes. */
export const SCHEDULE_EVERY_MS = 30_000;

export interface AutomationScheduleDeps extends RecordDueTimeDeps {
  automations: RecordDueTimeDeps['automations'] & Pick<SqliteAutomationRepository, 'transaction' | 'enabledIds'>;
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

  private record(id: number): boolean {
    if (this.closed || this.deps.isBlocked()) return false;
    const recorded = this.deps.automations.transaction(() => recordDueTime(id, new Date(this.deps.clock.now()), null, this.deps));
    if (!recorded) return false;
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: recorded.threadId } });
    return recorded.toStart;
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
