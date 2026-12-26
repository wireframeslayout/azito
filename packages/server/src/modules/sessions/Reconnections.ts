import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';

/**
 * Conversations whose runner may be there with no hub connected (a connection was lost, or the hub has just started): they are
 * tried again until the hub is connected or their process is seen to be gone, also when nothing is left to deliver (background
 * work goes on, and a runner that hears from no hub ends itself).
 */
export class Reconnections {
  private readonly waiting = new Set<number>();
  private readonly unreachable = new Set<number>();
  private running = false;
  private stopped = false;

  constructor(private readonly deps: {
    reconcile(sessionId: number): Promise<void>;
    isConnected(sessionId: number): boolean;
    isRunning(sessionId: number): Promise<boolean>;
    /** False for one that is archived, gone, or not the chat's: there is nothing to connect to. */
    mayHaveRunner(sessionId: number): boolean;
    changed(sessionId: number): void;
  }) {}

  /** The hub is going down: a pass still under way touches nothing more. */
  stop(): void {
    this.stopped = true;
  }

  /** The last try found the machine of the conversation out of reach. */
  isUnreachable(sessionId: number): boolean {
    return this.unreachable.has(sessionId) && !this.deps.isConnected(sessionId);
  }

  add(sessionId: number): void {
    this.waiting.add(sessionId);
  }

  /** One pass; one that is still going (a host that answers slowly) is not joined by another. */
  async retry(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const id of [...this.waiting]) if (!this.stopped) await this.tryOne(id);
    } finally {
      this.running = false;
    }
  }

  private async tryOne(id: number): Promise<void> {
    if (!this.deps.mayHaveRunner(id) || this.deps.isConnected(id)) return this.done(id);
    try {
      await this.deps.reconcile(id);
      if (this.deps.isConnected(id) || !(await this.deps.isRunning(id))) return this.done(id);
      this.mark(id, false);
    } catch (err) {
      // Tried again. (Why it could not be picked up is logged where it is picked up.)
      this.mark(id, err instanceof AgentUnreachableError);
    }
  }

  private done(id: number): void {
    this.waiting.delete(id);
    this.mark(id, false);
  }

  private mark(id: number, unreachable: boolean): void {
    if (this.stopped || this.unreachable.has(id) === unreachable) return;
    if (unreachable) this.unreachable.add(id);
    else this.unreachable.delete(id);
    this.deps.changed(id);
  }
}
