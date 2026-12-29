import type { Principal } from '../../shared/auth/Principal';
import type { SourceItem, SourceKind } from './AnswerSource';

/** `held` -> `sending` -> `sent` or `returned` -> `closed`; `held` -> `cancelled`. */
export type HeldAnswerState = 'held' | 'sending' | 'sent' | 'cancelled' | 'returned' | 'closed';

export interface HeldAnswer {
  id: string;
  source: SourceKind;
  itemId: string;
  rev: string;
  /** Null, like `answer`, once nothing needs it any more. */
  title: string | null;
  answer: unknown;
  answerHash: string;
  /** Who held it: the decision is theirs. */
  actor: Principal;
  state: HeldAnswerState;
  reasonCode: string | null;
  reason: string | null;
  /** Milliseconds since the epoch. */
  sendAt: number;
  createdAt: string;
  closedAt: string | null;
}

export type NewHeldAnswer = Pick<HeldAnswer, 'id' | 'source' | 'itemId' | 'rev' | 'title' | 'answer' | 'answerHash' | 'actor' | 'sendAt'>;

/** What the API shows of one. */
export interface HeldAnswerView {
  id: string;
  source: SourceKind;
  itemId: string;
  rev: string;
  state: HeldAnswerState;
  title: string | null;
  /** How long until it is sent; 0 for any state but `held`. */
  remainingMs: number;
  reasonCode: string | null;
  reason: string | null;
  /** Only of a returned one: what was answered, to be given again. */
  answer: Record<string, unknown> | null;
}

export class HeldAnswerError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: string,
    message: string,
    /** What the refusal is about, as it is now. */
    readonly item?: SourceItem,
  ) {
    super(message);
  }
}
