type PartialListener = (data: Record<string, unknown>) => void;

/** Who is watching conversations: changes go to everyone, the text being written to the watchers of one conversation. */
export class SessionEvents {
  private readonly watchers = new Map<number, Set<PartialListener>>();

  constructor(private readonly notify: (sessionId: number) => void) {}

  changed(sessionId: number): void {
    this.notify(sessionId);
  }

  partial(sessionId: number, data: Record<string, unknown>): void {
    for (const listener of this.watchers.get(sessionId) ?? []) listener(data);
  }

  /** Returns how to stop watching. */
  watch(sessionId: number, listener: PartialListener): () => void {
    const set = this.watchers.get(sessionId) ?? new Set<PartialListener>();
    set.add(listener);
    this.watchers.set(sessionId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.watchers.delete(sessionId);
    };
  }
}
