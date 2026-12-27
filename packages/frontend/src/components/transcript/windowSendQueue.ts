import { TEXT_SEPARATOR, type Submitted } from '../../lib/chatOutbox';

/** What became of one request to type a message into the window. */
export type SendOutcome = { kind: 'accepted' } | { kind: 'refused'; error: string } | { kind: 'unknown' };

export interface SendQueueItem {
  /** Input the message belongs to: a refusal puts it back into this conversation's input or draft. */
  draftKey: string;
  text: string;
  /** Runs just before the request goes out (e.g. waits for the current record read). */
  prepare: () => Promise<void>;
  send: () => Promise<SendOutcome>;
  accepted: () => void;
  /** Drops the bubble; used for the refused one and for the ones behind it that were never sent. */
  refused: () => void;
  /** Keeps the bubble with the mark that whether it arrived is not known. */
  unknown: () => void;
  /** Why messages behind an unknown outcome are put back into the input. */
  blockedReason: string;
}

export interface WindowSendQueue {
  submit: (item: SendQueueItem) => Promise<Submitted>;
}

interface Entry {
  item: SendQueueItem;
  resolve: (outcome: Submitted) => void;
}

/** Puts the given messages back into their inputs in written order: per input, the first one carries the reason and all. */
function restore(entries: readonly Entry[], error: string): void {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.item.draftKey);
    if (group) group.push(entry);
    else groups.set(entry.item.draftKey, [entry]);
  }
  for (const group of groups.values()) {
    const text = group.map((entry) => entry.item.text).join(TEXT_SEPARATOR);
    group.forEach((entry, index) => entry.resolve(index === 0 ? { error, restore: text } : 'returned'));
  }
}

/**
 * Sends what was typed into one window one at a time, in the order written: the hub has no queue, so two requests
 * at once are refused as `input_not_empty` or typed together. A refusal, or an outcome not known, stops the ones
 * behind it: they are never sent, their bubbles are dropped and their text goes back to the input in written order.
 */
export function createWindowSendQueue(): WindowSendQueue {
  const items: Entry[] = [];
  let pumping = false;

  const pump = async (): Promise<void> => {
    if (pumping) return;
    pumping = true;
    try {
      while (items.length > 0) {
        const entry = items[0]!;
        try {
          await entry.item.prepare();
        } catch {
          // The record could not be read: send with what was known before.
        }
        let outcome: SendOutcome;
        try {
          outcome = await entry.item.send();
        } catch {
          outcome = { kind: 'unknown' };
        }
        if (outcome.kind === 'accepted') {
          items.shift();
          entry.item.accepted();
          entry.resolve(null);
          continue;
        }
        if (outcome.kind === 'refused') {
          const drained = items.splice(0);
          for (const other of drained) other.item.refused();
          restore(drained, outcome.error);
          return;
        }
        // Whether it arrived is not known: not sent again, and nothing behind it is sent.
        items.shift();
        entry.item.unknown();
        entry.resolve(null);
        const behind = items.splice(0);
        if (behind.length > 0) {
          for (const other of behind) other.item.refused();
          restore(behind, behind[0]!.item.blockedReason);
        }
        return;
      }
    } finally {
      pumping = false;
      if (items.length > 0) void pump();
    }
  };

  return {
    submit: (item) =>
      new Promise<Submitted>((resolve) => {
        items.push({ item, resolve });
        void pump();
      }),
  };
}
