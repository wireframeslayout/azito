import { createHash } from 'node:crypto';
import type { Clock } from '../held-answers/HeldAnswerService';
import type { WaitingItems } from './WaitingItems';

export const GATHER_MS = 200;

export interface WaitingItemsWatcherDeps {
  items: Pick<WaitingItems, 'collect'>;
  /** Told when what waits is no longer what it was. */
  changed: () => void;
  clock: Clock;
  warn: (message: string) => void;
}

/** Notices that the list changed. Whatever may change it calls `touch`; the list itself decides whether it did. */
export class WaitingItemsWatcher {
  private last = '';
  private timer: unknown = null;
  private stopped = false;

  constructor(private readonly deps: WaitingItemsWatcherDeps) {}

  /** Takes the list as it is now for what is known. */
  start(): void {
    this.last = this.hash();
  }

  /** What comes while one look is waiting is covered by it: the wait is not begun again. */
  touch(): void {
    if (this.stopped || this.timer !== null) return;
    this.timer = this.deps.clock.setTimeout(() => {
      this.timer = null;
      this.look();
    }, GATHER_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.deps.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private look(): void {
    try {
      const now = this.hash();
      if (now === this.last) return;
      this.last = now;
      this.deps.changed();
    } catch (err) {
      this.deps.warn(`[waiting-items] the list could not be looked at (${err instanceof Error ? err.name : typeof err})`);
    }
  }

  private hash(): string {
    const seen = this.deps.items.collect().items.map(({ source, itemId, rev }) => [source, itemId, rev]);
    return createHash('sha256').update(JSON.stringify(seen)).digest('hex');
  }
}
