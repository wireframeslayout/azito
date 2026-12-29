// What is shown of the messages the conversation's record does not have yet: the one being answered, as an ordinary message
// at the end; the ones behind it as waiting or being sent.
import type { Outgoing } from '../../lib/chatOutbox';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import type { SessionDetail } from './sessionTypes';
import { waitingTurns } from './waitingTurns';

type Turn = SessionDetail['turns'][number];

/** A message kept on screen until the record has it. */
export interface Held {
  commandId: string;
  text: string;
  at: string;
}

export interface Queued {
  key: string;
  /** Stable command identity, even while the rendered queue position changes. */
  commandId?: string;
  text: string;
  /** `unconfirmed`: whether it arrived is not known; the person sends it again (`id`) or lets it go. */
  state: 'sending' | 'waiting' | 'unconfirmed';
  id?: string;
  error?: string | null;
}

/** Nothing here is sending it and it was last sent this long ago: it is not said to be on its way any more. */
const QUIET_MS = 60_000;

/** When the first of them will be that old, so that the view is drawn again then. Null: none will. */
export function nextQuiet(outgoing: readonly Outgoing[], now: number): number | null {
  const ahead = outgoing.filter((item) => !item.accepted && !item.sending)
    .map((item) => (item.postedAt ?? Date.parse(item.at)) + QUIET_MS + 1 - now).filter((wait) => wait > 0);
  return ahead.length > 0 ? Math.min(...ahead) : null;
}

/**
 * By the ID only: Claude Code records a message under the ID it was sent with (also a slash command, and one sent while it was
 * working). The same words are no sign of the same message - "yes" is said twice.
 */
export const isRecorded = (entries: readonly TranscriptEntry[], message: Pick<Held, 'commandId'>): boolean =>
  entries.some((entry) => entry.uuid === message.commandId);

/** The hub writes `2026-01-01 00:00:00`, in UTC. */
const isoOf = (stored: string) => `${stored.replace(' ', 'T')}Z`;

export const heldOf = (turn: Turn & { text: string }): Held => ({ commandId: turn.commandId, text: turn.text, at: isoOf(turn.createdAt) });

/** The turn being answered, when it has a text to show. */
export function headTurn(turns: readonly Turn[]): (Turn & { text: string }) | null {
  // A notice from another conversation is not a message the person sent: it is shown from the record as a system row.
  const head = turns.find((turn) => turn.kind !== 'notice' && (turn.state === 'accepted' || turn.state === 'running'));
  return head?.text ? { ...head, text: head.text } : null;
}

export const entryOf = (id: string, text: string, at: string): TranscriptEntry => ({ uuid: id, type: 'user', timestamp: at, blocks: [{ kind: 'text', text }] });

export interface Pending {
  /** To show after the recorded entries. */
  entries: TranscriptEntry[];
  /** The entry still on its way to the hub (drawn as "sending"), when one is drawn as an entry. */
  sendingEntryId: string | null;
  queued: Queued[];
  /** True while something has not been accepted by the hub yet. */
  sending: boolean;
}

export function pendingMessages(recorded: readonly TranscriptEntry[], held: readonly Held[], turns: readonly Turn[], outgoing: readonly Outgoing[], now: number): Pending {
  const waiting = waitingTurns(turns);
  const behind = new Set(waiting.map((turn) => turn.commandId));
  const listed = new Set(turns.map((turn) => turn.commandId));
  const entries = held.filter((message) => !behind.has(message.commandId) && !isRecorded(recorded, message))
    .map((message) => entryOf(message.commandId, message.text, message.at));
  const queued: Queued[] = waiting.map((turn) => ({ key: `turn-${turn.id}`, commandId: turn.commandId, text: turn.text ?? '', state: 'waiting' }));
  // Nothing is being answered or shown ahead: the first one on its way is the next message of the conversation.
  let ahead = entries.length > 0 || headTurn(turns) !== null;
  // Behind one whose outcome is not known nothing is sent.
  let blocked = false;
  let sending = false;
  let sendingEntryId: string | null = null;
  for (const item of outgoing) {
    if (listed.has(item.id) || isRecorded(recorded, { commandId: item.id })) continue;
    const quiet = !item.sending && now - (item.postedAt ?? Date.parse(item.at)) > QUIET_MS;
    if (!item.accepted && !item.sending && (item.error !== null || (!blocked && quiet))) {
      queued.push({ key: item.id, id: item.id, text: item.text, state: 'unconfirmed', error: item.error });
      blocked = true;
      ahead = true;
      continue;
    }
    const state = blocked && !item.accepted ? 'waiting' : 'sending';
    sending ||= !item.accepted && state === 'sending';
    if (ahead) queued.push({ key: item.id, text: item.text, state: item.accepted ? 'waiting' : state });
    else {
      entries.push(entryOf(item.id, item.text, item.at));
      if (!item.accepted && state === 'sending') sendingEntryId = item.id;
    }
    ahead = true;
  }
  return { entries, sendingEntryId, queued, sending };
}
