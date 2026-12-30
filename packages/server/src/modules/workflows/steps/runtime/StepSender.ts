import { setTimeout as delay } from 'timers/promises';
import type { RunRef } from '../../../runs/Run';
import { NoPlaceError, type StepConversations } from './StepConversations';
import type { SqliteStepSessionRepository } from './SqliteStepSessionRepository';

export interface StepMessage {
  run: RunRef;
  rowId: number;
  sessionId: number;
  commandId: string;
  text: string;
}

/** Sends what a step says to its conversation, waiting for a place when every one is taken. */
export class StepSender {
  private waiting = new Map<number, AbortController>();
  private closed = false;

  constructor(private conversations: StepConversations, private rows: SqliteStepSessionRepository, private retryMs: number) {}

  /** Rejects when the message was refused for good, or the row was called off while it waited. */
  async send({ run, rowId, sessionId, commandId, text }: StepMessage): Promise<void> {
    const controller = new AbortController();
    this.waiting.set(rowId, controller);
    try {
      for (;;) {
        controller.signal.throwIfAborted();
        try {
          await this.conversations.send(sessionId, { id: commandId, text }, controller.signal);
          return;
        } catch (err) {
          if (!(err instanceof NoPlaceError)) throw err;
        }
        this.rows.setWaitingForPlace(run, rowId, true);
        await delay(this.retryMs, undefined, { signal: controller.signal });
      }
    } finally {
      this.waiting.delete(rowId);
      // A hub that stops leaves the row as it is, for the next start to go on from.
      if (!this.closed) {
        this.rows.setWaitingForPlace(run, rowId, false);
        this.rows.clearRecordedText(run, rowId);
      }
    }
  }

  /** Whether the message of the row is on its way. */
  isSending(rowId: number): boolean {
    return this.waiting.has(rowId);
  }

  close(): void {
    this.closed = true;
    for (const controller of this.waiting.values()) controller.abort();
  }

  /** The row is called off: it stops waiting. */
  abort(rowId: number): void {
    this.waiting.get(rowId)?.abort();
  }
}
