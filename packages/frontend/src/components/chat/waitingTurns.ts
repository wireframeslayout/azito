import type { TranscriptEntry } from '../transcript/transcriptTypes';
import type { SessionDetail } from './sessionTypes';

type Turn = SessionDetail['turns'][number];

/** The messages behind the one being answered. */
export function waitingTurns(turns: readonly Turn[]): Turn[] {
  return turns.filter((turn) => turn.state === 'accepted' || turn.state === 'running').slice(1);
}

const textOf = (entry: TranscriptEntry) => entry.blocks.map((block) => (block.kind === 'text' ? block.text : '')).join('').trim();

/**
 * The entries without the waiting messages the agent has already written down: they are shown as waiting instead, not as one more
 * message that was sent. At most one entry per waiting turn, looked for from the end.
 */
export function withoutWaiting(entries: TranscriptEntry[], waiting: readonly Turn[]): TranscriptEntry[] {
  const hidden = new Set<string>();
  for (const turn of waiting) {
    const found = [...entries].reverse().find((entry) => entry.type === 'user' && !hidden.has(entry.uuid)
      && (entry.uuid === turn.commandId || textOf(entry) === turn.text?.trim()));
    if (found) hidden.add(found.uuid);
  }
  return hidden.size === 0 ? entries : entries.filter((entry) => !hidden.has(entry.uuid));
}
