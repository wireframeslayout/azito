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
  text: string;
  sending: boolean;
}

/** A record of the same text made before the message was written is another message. */
const CLOCK_SLACK_MS = 5000;

const textOf = (entry: TranscriptEntry) => entry.blocks.map((block) => (block.kind === 'text' ? block.text : '')).join('').trim();

export function isRecorded(entries: readonly TranscriptEntry[], message: Held): boolean {
  // Claude Code records a message under the ID it was sent with; the text is the fallback where it does not.
  const since = Date.parse(message.at) - CLOCK_SLACK_MS;
  return entries.some((entry) => entry.uuid === message.commandId
    || (entry.type === 'user' && entry.timestamp !== null && Date.parse(entry.timestamp) >= since && textOf(entry) === message.text.trim()));
}

/** The hub writes `2026-01-01 00:00:00`, in UTC. */
const isoOf = (stored: string) => `${stored.replace(' ', 'T')}Z`;

export const heldOf = (turn: Turn & { text: string }): Held => ({ commandId: turn.commandId, text: turn.text, at: isoOf(turn.createdAt) });

/** The turn being answered, when it has a text to show. */
export function headTurn(turns: readonly Turn[]): (Turn & { text: string }) | null {
  const head = turns.find((turn) => turn.state === 'accepted' || turn.state === 'running');
  return head?.text ? { ...head, text: head.text } : null;
}

export const entryOf = (id: string, text: string, at: string): TranscriptEntry => ({ uuid: id, type: 'user', timestamp: at, blocks: [{ kind: 'text', text }] });

export interface Pending {
  /** To show after the recorded entries. */
  entries: TranscriptEntry[];
  queued: Queued[];
  /** True while something has not been accepted by the hub yet. */
  sending: boolean;
}

export function pendingMessages(recorded: readonly TranscriptEntry[], held: readonly Held[], turns: readonly Turn[], outgoing: readonly Outgoing[]): Pending {
  const waiting = waitingTurns(turns);
  const behind = new Set(waiting.map((turn) => turn.commandId));
  const listed = new Set(turns.map((turn) => turn.commandId));
  const entries = held.filter((message) => !behind.has(message.commandId) && !isRecorded(recorded, message))
    .map((message) => entryOf(message.commandId, message.text, message.at));
  const queued: Queued[] = waiting.map((turn) => ({ key: `turn-${turn.id}`, text: turn.text ?? '', sending: false }));
  // Nothing is being answered or shown ahead: the first one on its way is the next message of the conversation.
  let ahead = entries.length > 0 || headTurn(turns) !== null;
  for (const item of outgoing) {
    if (item.commandId !== null && (listed.has(item.commandId) || isRecorded(recorded, { commandId: item.commandId, text: item.text, at: item.at }))) continue;
    if (ahead) queued.push({ key: item.key, text: item.text, sending: item.commandId === null });
    else entries.push(entryOf(item.commandId ?? item.key, item.text, item.at));
    ahead = true;
  }
  return { entries, queued, sending: outgoing.some((item) => item.commandId === null) };
}
