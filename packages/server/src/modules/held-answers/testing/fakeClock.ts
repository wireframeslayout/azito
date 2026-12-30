import type { Clock } from '../HeldAnswerService';

/** A clock the test moves: nothing waits for real time. */
export class FakeClock implements Clock {
  private time = 1_000_000;
  private next = 0;
  private readonly timers = new Map<number, { at: number; work: () => void }>();

  now(): number {
    return this.time;
  }

  setTimeout(work: () => void, ms: number): number {
    this.timers.set(++this.next, { at: this.time + ms, work });
    return this.next;
  }

  clearTimeout(timer: unknown): void {
    this.timers.delete(timer as number);
  }

  /** The wall clock is set; what is timed keeps the time it had left. */
  jump(ms: number): void {
    this.time += ms;
    for (const timer of this.timers.values()) timer.at += ms;
  }

  /** Lets time pass, runs what is due, and lets what that started settle. */
  async advance(ms: number): Promise<void> {
    this.time += ms;
    for (const [id, timer] of [...this.timers]) {
      if (timer.at > this.time || !this.timers.delete(id)) continue;
      timer.work();
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}
