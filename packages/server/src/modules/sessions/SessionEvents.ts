import type { RequestKind } from './requests/PendingRequest';

/** A request that started waiting for the user. */
export interface SessionWaiting {
  sessionId: number;
  requestId: number;
  number: number;
  projectId: number;
  serverName: string;
  title: string | null;
  kind: RequestKind;
}

export interface SessionWatcher {
  partial(data: Record<string, unknown>): void;
  changed(): void;
}

/** Who is watching conversations: changes go to everyone, the text being written to the watchers of one conversation. */
export class SessionEvents {
  private readonly watchers = new Map<number, Set<SessionWatcher>>();
  private readonly listeners = new Set<(sessionId: number) => void>();

  constructor(private readonly notify: (sessionId: number) => void) {}

  changed(sessionId: number): void {
    this.notify(sessionId);
    for (const listener of this.listeners) listener(sessionId);
    for (const watcher of this.watchers.get(sessionId) ?? []) watcher.changed();
  }

  /** Every change of every conversation (the delivery of messages between conversations watches for these). */
  subscribe(listener: (sessionId: number) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  partial(sessionId: number, data: Record<string, unknown>): void {
    for (const watcher of this.watchers.get(sessionId) ?? []) watcher.partial(data);
  }

  /** Returns how to stop watching. */
  watch(sessionId: number, watcher: SessionWatcher): () => void {
    const set = this.watchers.get(sessionId) ?? new Set<SessionWatcher>();
    set.add(watcher);
    this.watchers.set(sessionId, set);
    return () => {
      set.delete(watcher);
      if (set.size === 0) this.watchers.delete(sessionId);
    };
  }
}
