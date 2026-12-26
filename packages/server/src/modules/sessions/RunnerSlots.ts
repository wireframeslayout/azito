import { SessionError } from './Session';

export interface SlotChecks {
  /** The machine a conversation runs on: each has places of its own. */
  machineOf(sessionId: number): string;
  isRunning(sessionId: number): Promise<boolean>;
  isConnected(sessionId: number): boolean;
  /**
   * The conversations that had a process before this hub started, on the machine of `sessionId` (the light look: files,
   * locks, the process list).
   */
  existing(sessionId: number): Promise<number[]>;
  /** Ends the idle runner used longest ago (not that of `sessionId`); false when none can be ended. */
  endIdle(sessionId: number): Promise<boolean>;
}

/**
 * How many conversations have a process on each machine. A place is taken before the start, so that starts at the same time cannot share
 * one, and is given up only when the process is certainly gone, not when its connection is. Nothing is given out before
 * what was already running has been counted.
 */
export class RunnerSlots {
  private readonly taken = new Set<number>();
  /** Taken for a start that has not ended yet. */
  private readonly starting = new Set<number>();
  private readonly counted = new Map<string, Promise<void>>();

  constructor(private readonly max: number, private readonly checks: SlotChecks) {}

  async reserve(sessionId: number): Promise<void> {
    await this.count(sessionId);
    if (this.isFull(sessionId)) await this.prune();
    while (this.isFull(sessionId)) {
      if (!(await this.checks.endIdle(sessionId))) {
        throw new SessionError(409, 'too_many_conversations', `${this.max} conversations are running on that machine already`);
      }
      await this.prune();
    }
    // Nothing is awaited between the last look and taking the place.
    this.taken.add(sessionId);
    this.starting.add(sessionId);
  }

  /** A process that is there: counted whatever the limit. */
  occupy(sessionId: number): void {
    this.taken.add(sessionId);
  }

  /** The start (or what was to start) is over. */
  settle(sessionId: number): void {
    this.starting.delete(sessionId);
  }

  private isFull(sessionId: number): boolean {
    if (this.taken.has(sessionId)) return false;
    const machine = this.checks.machineOf(sessionId);
    return [...this.taken].filter((id) => this.checks.machineOf(id) === machine).length >= this.max;
  }

  /**
   * Each machine is counted once, by the first who wants a place there (one that does not answer holds up no other). A
   * count that failed is made again by the next one.
   */
  private count(sessionId: number): Promise<void> {
    const machine = this.checks.machineOf(sessionId);
    let counted = this.counted.get(machine);
    if (!counted) {
      counted = this.checks.existing(sessionId).then(
        (ids) => { for (const id of ids) this.taken.add(id); },
        (err: unknown) => {
          this.counted.delete(machine);
          throw err;
        },
      );
      this.counted.set(machine, counted);
    }
    return counted;
  }

  private isHeld(sessionId: number): boolean {
    return this.starting.has(sessionId) || this.checks.isConnected(sessionId);
  }

  private async prune(): Promise<void> {
    for (const id of [...this.taken]) {
      // A check that cannot be made keeps the place: it is not known to be free.
      if (this.isHeld(id) || await this.checks.isRunning(id).catch(() => true)) continue;
      // Looked at again: a start may have begun while the processes were listed.
      if (!this.isHeld(id)) this.taken.delete(id);
    }
  }
}
