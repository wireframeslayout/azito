import { SessionError } from './Session';

/**
 * How many conversations have a process. A place is taken before the start, so that starts at the same time cannot share
 * one, and is given up only when the process is certainly gone, not when its connection is.
 */
export class RunnerSlots {
  private readonly taken = new Set<number>();
  /** Taken for a start that has not ended yet. */
  private readonly starting = new Set<number>();

  constructor(
    private readonly max: number,
    private readonly isRunning: (sessionId: number) => Promise<boolean>,
    private readonly isConnected: (sessionId: number) => boolean,
  ) {}

  async reserve(sessionId: number): Promise<void> {
    if (!this.taken.has(sessionId) && this.taken.size >= this.max) await this.prune();
    // Nothing is awaited between this look and taking the place.
    if (!this.taken.has(sessionId) && this.taken.size >= this.max) {
      throw new SessionError(409, 'too_many_conversations', `${this.max} conversations are running already`);
    }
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

  private isHeld(sessionId: number): boolean {
    return this.starting.has(sessionId) || this.isConnected(sessionId);
  }

  private async prune(): Promise<void> {
    for (const id of [...this.taken]) {
      if (this.isHeld(id) || await this.isRunning(id)) continue;
      // Looked at again: a start may have begun while the processes were listed.
      if (!this.isHeld(id)) this.taken.delete(id);
    }
  }
}
