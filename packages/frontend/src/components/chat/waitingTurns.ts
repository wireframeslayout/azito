import type { TranscriptEntry } from '../transcript/transcriptTypes';
import type { SessionDetail } from './sessionTypes';

type Turn = SessionDetail['turns'][number];

/** The messages behind the one being answered. */
export function waitingTurns(turns: readonly Turn[]): Turn[] {
  return turns.filter((turn) => turn.kind !== 'notice' && (turn.state === 'accepted' || turn.state === 'running')).slice(1);
}

/**
 * The entries without the waiting messages the agent has already written down (under the ID they were sent with): they are
 * shown as waiting instead, not as one more message that was sent.
 */
export function withoutWaiting(entries: TranscriptEntry[], waiting: readonly Turn[]): TranscriptEntry[] {
  const hidden = new Set(waiting.map((turn) => turn.commandId));
  return entries.some((entry) => hidden.has(entry.uuid)) ? entries.filter((entry) => !hidden.has(entry.uuid)) : entries;
}
