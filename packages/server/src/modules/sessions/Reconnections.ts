/**
 * Conversations whose runner may be there with no hub connected (a connection was lost, or the hub has just started): they are
 * tried again until the hub is connected or their process is seen to be gone, also when nothing is left to deliver (background
 * work goes on, and a runner that hears from no hub ends itself).
 */
export class Reconnections {
  private readonly waiting = new Set<number>();
  private running = false;

  constructor(private readonly deps: {
    reconcile(sessionId: number): Promise<void>;
    isConnected(sessionId: number): boolean;
    isRunning(sessionId: number): Promise<boolean>;
    isOpen(sessionId: number): boolean;
  }) {}

  add(sessionId: number): void {
    this.waiting.add(sessionId);
  }

  /** One pass; one that is still going (a host that answers slowly) is not joined by another. */
  async retry(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const id of [...this.waiting]) await this.tryOne(id);
    } finally {
      this.running = false;
    }
  }

  private async tryOne(id: number): Promise<void> {
    if (!this.deps.isOpen(id) || this.deps.isConnected(id)) return void this.waiting.delete(id);
    try {
      await this.deps.reconcile(id);
      if (this.deps.isConnected(id) || !(await this.deps.isRunning(id))) this.waiting.delete(id);
    } catch {
      // The host cannot be reached: tried again. (Why is logged where the conversation is picked up.)
    }
  }
}
