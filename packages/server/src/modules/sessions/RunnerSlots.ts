import { SessionError } from './Session';

export interface ScheduledConversation {
  id: number;
  number: number;
  title: string | null;
}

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
  /** How many conversations `endIdle` could end right now on the machine of `sessionId` (not that of `sessionId`). */
  idleCandidates(sessionId: number): number;
  /** Those on the machine of `sessionId` that are not ended to make a place because something is scheduled. */
  scheduled(sessionId: number): ScheduledConversation[];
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

  /** `maxOf` is read for every look: null means unlimited. */
  constructor(private readonly maxOf: (machine: string) => number | null, private readonly checks: SlotChecks) {}

  async reserve(sessionId: number): Promise<void> {
    await this.count(sessionId);
    // A conversation that had a place earlier (it was counted, or ran before) may have ended by itself: a place is kept only
    // while it still runs. Looked at before the limit, so a resumed conversation cannot pass as already holding one.
    if (this.taken.has(sessionId)) await this.releaseIfGone(sessionId);
    if (this.isFull(sessionId)) await this.prune();
    const limit = this.limitOf(sessionId);
    if (limit !== null && this.isFull(sessionId) && this.checks.idleCandidates(sessionId) < this.needed(sessionId)) {
      throw this.tooMany(sessionId, limit);
    }
    while (this.isFull(sessionId)) {
      const current = this.limitOf(sessionId);
      if (current === null) break;
      if (!(await this.checks.endIdle(sessionId))) throw this.tooMany(sessionId, current);
      await this.prune();
    }
    // Nothing is awaited between the last look and taking the place.
    this.taken.add(sessionId);
    this.starting.add(sessionId);
  }

  /** The runner is ended for a new start of the same conversation: its place is not given away meanwhile. */
  keep(sessionId: number): void {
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

  private limitOf(sessionId: number): number | null {
    return this.maxOf(this.checks.machineOf(sessionId));
  }

  private runningOn(machine: string): number {
    let count = 0;
    for (const id of this.taken) if (this.checks.machineOf(id) === machine) count++;
    return count;
  }

  /** How many have to be ended for `sessionId` to fit; 0 when it fits now or the limit is unlimited. */
  private needed(sessionId: number): number {
    const max = this.limitOf(sessionId);
    if (max === null) return 0;
    return Math.max(0, this.runningOn(this.checks.machineOf(sessionId)) - max + 1);
  }

  private isFull(sessionId: number): boolean {
    if (this.taken.has(sessionId)) return false;
    const max = this.limitOf(sessionId);
    if (max === null) return false;
    return this.runningOn(this.checks.machineOf(sessionId)) >= max;
  }

  private tooMany(sessionId: number, limit: number): SessionError {
    const serverName = this.checks.machineOf(sessionId);
    return new SessionError(409, 'too_many_conversations', `${limit} conversations are running on that machine already (change the limit in the server's overview)`, { limit, serverName, scheduled: this.checks.scheduled(sessionId) });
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
    for (const id of [...this.taken]) await this.releaseIfGone(id);
  }

  /** Gives up the place of a conversation whose process is certainly gone; a check that cannot be made keeps it. */
  private async releaseIfGone(sessionId: number): Promise<void> {
    if (this.isHeld(sessionId) || await this.checks.isRunning(sessionId).catch(() => true)) return;
    // Looked at again: a start may have begun while the processes were listed.
    if (!this.isHeld(sessionId)) this.taken.delete(sessionId);
  }
}
