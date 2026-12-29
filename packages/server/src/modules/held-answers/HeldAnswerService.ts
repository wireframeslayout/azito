import { createHash } from 'node:crypto';
import type { Principal } from '../../shared/auth/Principal';
import { SourceRefusal, type AnswerSource, type SourceItem, type SourceKind } from './AnswerSource';
import { HeldAnswerError, type HeldAnswer, type HeldAnswerView } from './HeldAnswer';
import type { SqliteHeldAnswerRepository } from './SqliteHeldAnswerRepository';

export const SEND_DELAY_MS = 5000;

export interface Clock {
  now(): number;
  setTimeout(work: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (work, ms) => setTimeout(work, ms),
  clearTimeout: (timer) => clearTimeout(timer as NodeJS.Timeout),
};

export interface HeldAnswerServiceDeps {
  repo: SqliteHeldAnswerRepository;
  sources: Record<SourceKind, AnswerSource<unknown>>;
  /** Why nothing may be sent now, or null. */
  blocked: () => string | null;
  clock: Clock;
  delayMs: number;
  /** Told of each change of state. */
  changed: (answer: HeldAnswer) => void;
  warn: (message: string) => void;
}

export interface HoldInput {
  /** A UUID the sender made: sending it again is the same answer. */
  id: string;
  source: SourceKind;
  itemId: string;
  rev: string;
  answer: unknown;
  openedDetail?: boolean;
}

/** The same value whatever order its keys were written in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) => (
    typeof part === 'object' && part !== null && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)))
      : part
  ));
}

function hashOf({ source, itemId, rev, answer }: HoldInput): string {
  return createHash('sha256').update(canonical({ source, itemId, rev, answer })).digest('hex');
}

/**
 * Keeps an answer for a while, during which it can be taken back, and then gives it to what waits for it. What differs
 * between the things that wait is behind `AnswerSource`.
 */
export class HeldAnswerService {
  private readonly timers = new Map<string, unknown>();
  private readonly sending = new Set<string>();
  private stopped = false;

  constructor(private readonly deps: HeldAnswerServiceDeps) {}

  /** `created: false`: the ID had already held this answer, which is returned as it is now. */
  hold(input: HoldInput, actor: Principal): { answer: HeldAnswerView; created: boolean } {
    const id = input.id.toLowerCase();
    const answerHash = hashOf(input);
    const closed: HeldAnswer[] = [];
    const { row, created } = this.deps.repo.transaction(() => {
      const known = this.deps.repo.find(id);
      if (known) {
        if (known.answerHash !== answerHash) throw new HeldAnswerError(409, 'id_reused', 'This ID was used for another answer');
        return { row: known, created: false };
      }
      const item = this.assertHoldable(input);
      for (const old of this.deps.repo.returnedFor(input.source, input.itemId)) {
        this.deps.repo.close(old.id);
        closed.push(this.require(old.id));
      }
      const row = this.deps.repo.insert({
        id, source: input.source, itemId: input.itemId, rev: input.rev, title: item.title, answer: input.answer, answerHash, actor,
        sendAt: this.deps.clock.now() + this.deps.delayMs,
      });
      return { row, created: true };
    });
    if (created) {
      this.arm(id, this.deps.delayMs);
      for (const old of closed) this.notify(old);
      this.notify(row);
    }
    return { answer: this.view(row), created };
  }

  /** Held, being sent and returned ones, oldest first. */
  list(): HeldAnswerView[] {
    return this.deps.repo.visible().map((row) => this.view(row));
  }

  /** Takes a held answer back. Not possible any more once it is being sent. */
  cancel(id: string): HeldAnswerView {
    const known = id.toLowerCase();
    if (this.deps.repo.cancel(known)) {
      this.disarm(known);
      this.announce(known);
    } else if (this.require(known).state !== 'cancelled') {
      throw new HeldAnswerError(409, 'already_sending', 'The answer is being sent or was sent: it cannot be taken back');
    }
    return this.view(this.require(known));
  }

  /** The user is done with a returned answer. */
  dismiss(id: string): HeldAnswerView {
    const known = id.toLowerCase();
    if (this.deps.repo.close(known)) this.announce(known);
    else if (this.require(known).state !== 'closed') throw new HeldAnswerError(409, 'not_returned', 'Only a returned answer can be put away');
    return this.view(this.require(known));
  }

  /** Takes up what an earlier run left: one being sent at once (the source takes the same ID once), a held one when its time is up. */
  start(): void {
    if (this.stopped) return;
    for (const row of this.deps.repo.unsent()) this.arm(row.id, row.state === 'sending' ? 0 : this.remaining(row));
  }

  /** Nothing more is sent. What fails from now on stays as it is, for the next start. */
  stop(): void {
    this.stopped = true;
    for (const id of [...this.timers.keys()]) this.disarm(id);
  }

  private assertHoldable(input: HoldInput): SourceItem {
    const source = this.deps.sources[input.source];
    const item = source.read(input.itemId);
    if (!item) throw new HeldAnswerError(404, 'not_found', 'There is no such thing to answer');
    if (!item.open) throw new HeldAnswerError(409, 'not_open', 'It does not wait for an answer any more', item);
    if (item.rev !== input.rev) throw new HeldAnswerError(409, 'changed', 'It has changed since it was read', item);
    if (item.openFirst && input.openedDetail !== true) {
      throw new HeldAnswerError(409, 'open_detail_first', 'Open its detail before answering it', item);
    }
    try {
      source.check(input.itemId, input.answer);
    } catch (err) {
      if (err instanceof SourceRefusal) throw new HeldAnswerError(400, err.code, err.message);
      throw err;
    }
    if (this.deps.repo.isPending(input.source, input.itemId)) {
      throw new HeldAnswerError(409, 'already_held', 'An answer to it is already waiting to be sent', item);
    }
    return item;
  }

  private arm(id: string, ms: number): void {
    if (this.stopped) return;
    this.disarm(id);
    this.timers.set(id, this.deps.clock.setTimeout(() => {
      this.timers.delete(id);
      void this.send(id).catch((err: unknown) => {
        // The name of the error only: its message could quote what was answered.
        this.deps.warn(`[held-answers] ${id} could not be processed (${err instanceof Error ? err.name : typeof err})`);
      });
    }, ms));
  }

  private disarm(id: string): void {
    if (!this.timers.has(id)) return;
    this.deps.clock.clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  private async send(id: string): Promise<void> {
    if (this.stopped || this.sending.has(id)) return;
    const row = this.require(id);
    if (row.state !== 'held' && row.state !== 'sending') return;
    if (this.deps.blocked() !== null) return this.arm(id, this.deps.delayMs);
    if (row.state === 'held') {
      if (!this.deps.repo.take(id)) return;
      this.announce(id);
    }
    this.sending.add(id);
    try {
      await this.deliver(row);
    } finally {
      this.sending.delete(id);
    }
  }

  private async deliver(row: HeldAnswer): Promise<void> {
    try {
      await this.deps.sources[row.source].answer(row.itemId, { rev: row.rev, answer: row.answer, answerId: row.id, actor: row.actor });
    } catch (err) {
      return this.failed(row, err);
    }
    if (this.deps.repo.sent(row.id)) this.announce(row.id);
  }

  private failed(row: HeldAnswer, err: unknown): void {
    if (this.stopped) return;
    // Held back meanwhile (a rollback began): it goes on waiting.
    if (this.deps.blocked() !== null) return this.arm(row.id, this.deps.delayMs);
    const refusal = err instanceof SourceRefusal ? err : null;
    if (!refusal) this.deps.warn(`[held-answers] ${row.id} (${row.source}) could not be sent`);
    const [code, reason] = refusal ? [refusal.code, refusal.message] : ['failed', 'The answer could not be sent'];
    if (this.deps.repo.returned(row.id, code, reason)) this.announce(row.id);
  }

  private require(id: string): HeldAnswer {
    const row = this.deps.repo.find(id);
    if (!row) throw new HeldAnswerError(404, 'not_found', 'No such held answer');
    return row;
  }

  private announce(id: string): void {
    this.notify(this.require(id));
  }

  /** The one place listeners are told: one that throws stops nothing. */
  private notify(answer: HeldAnswer): void {
    try {
      this.deps.changed(answer);
    } catch {
      this.deps.warn(`[held-answers] ${answer.id}: its change could not be told`);
    }
  }

  /** Between 0 and the delay, whatever the clock has done meanwhile. */
  private remaining(row: HeldAnswer): number {
    return Math.min(Math.max(row.sendAt - this.deps.clock.now(), 0), this.deps.delayMs);
  }

  private view(row: HeldAnswer): HeldAnswerView {
    const { id, source, itemId, rev, state, title, reasonCode, reason } = row;
    return {
      id, source, itemId, rev, state, title, reasonCode, reason,
      remainingMs: state === 'held' ? this.remaining(row) : 0,
      answer: state === 'returned' ? (row.answer as Record<string, unknown>) : null,
    };
  }
}
