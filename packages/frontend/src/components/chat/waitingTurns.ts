import type { TranscriptEntry } from '../transcript/transcriptTypes';
import type { SessionDetail } from './sessionTypes';

type Turn = SessionDetail['turns'][number];

/** A notice from another conversation and an answer the hub put into words are not messages the person sent. */
export const isSentByPerson = (turn: Turn): boolean => turn.kind !== 'notice' && turn.kind !== 'answer';

/** The messages behind the one being answered. */
export function waitingTurns(turns: readonly Turn[]): Turn[] {
  return turns.filter((turn) => isSentByPerson(turn) && (turn.state === 'accepted' || turn.state === 'running')).slice(1);
}

/**
 * The entries without the waiting messages the agent has already written down (under the ID they were sent with): they are
 * shown as waiting instead, not as one more message that was sent.
 */
export function withoutWaiting(entries: TranscriptEntry[], waiting: readonly Turn[]): TranscriptEntry[] {
  const hidden = new Set(waiting.map((turn) => turn.commandId));
  return entries.some((entry) => hidden.has(entry.uuid)) ? entries.filter((entry) => !hidden.has(entry.uuid)) : entries;
}
