import type { RouteResponse } from '@azito/contract';
import { parseConversationNotice, type ConversationNotice } from '@azito/shared';
import type { TranscriptEntry } from '../../transcript/transcriptTypes';

export type InlineMessage = RouteResponse<'GET /api/messages'>[number];

/** What is known of the messages of one conversation. */
export interface InlineMessages {
  byId: ReadonlyMap<string, InlineMessage>;
  /** The messages this conversation sent, oldest first. */
  sent: readonly InlineMessage[];
  /** Notices whose message is not to be had for now. */
  unavailable: ReadonlySet<string>;
}

/** How an interactive Claude Code records what arrived while it was idle: the text inside its own wrapper. */
const PEER_WRAPPER = /^Another Claude session sent a message:\n(.*)\n\nThis came from another Claude session/;

function noticeOf(entry: TranscriptEntry): ConversationNotice | null {
  const marked = entry.systemKind === 'peer_message';
  if (entry.type !== 'user' && !marked) return null;
  const [block, ...rest] = entry.blocks;
  if (rest.length > 0 || block?.kind !== 'text') return null;
  // The wrapper is taken off only where the harness itself says it is from a peer: a person's text is never unwrapped.
  const inside = marked ? PEER_WRAPPER.exec(block.text)?.[1] : undefined;
  return parseConversationNotice(inside ?? block.text);
}

export function noticeIds(entries: readonly TranscriptEntry[]): string[] {
  return [...new Set(entries.flatMap((entry) => noticeOf(entry)?.messageId ?? []))];
}

function textBlocks(text: string): TranscriptEntry['blocks'] {
  return [{ kind: 'text', text }];
}

function received(entry: TranscriptEntry, notice: ConversationNotice, messages: InlineMessages): TranscriptEntry {
  const found = messages.byId.get(notice.messageId);
  const message = found?.direction === 'in' ? found : null;
  // A person's own entry is a notice only when the message is known to be for this conversation.
  if (!message && entry.type === 'user') return entry;
  const base = { uuid: entry.uuid, type: 'system' as const, systemKind: 'peer_message' as const, timestamp: entry.timestamp };
  if (message) {
    return { ...base, blocks: textBlocks(message.text), conversationMessage: { direction: 'in', load: 'loaded', peerName: message.from.name } };
  }
  const load = found || messages.unavailable.has(notice.messageId) ? 'failed' : 'loading';
  return { ...base, blocks: [], conversationMessage: { direction: 'in', load, peerName: `W-${notice.fromNumber}` } };
}

/** Notices become rows of the received message. The same array when there is none. */
export function replaceNotices(entries: TranscriptEntry[], messages: InlineMessages): TranscriptEntry[] {
  let changed = false;
  const replaced = entries.map((entry) => {
    const notice = noticeOf(entry);
    if (!notice) return entry;
    const next = received(entry, notice, messages);
    changed ||= next !== entry;
    return next;
  });
  return changed ? replaced : entries;
}

/** To the second: that is all a message's time has. */
function secondsOf(timestamp: string): number {
  return Math.floor(Date.parse(timestamp) / 1000);
}

/** `after`: the time of the record above. A row put off past later records takes it, so that the dates never go back. */
function sentRow(message: InlineMessage, seconds: number, after: string | null): TranscriptEntry {
  return {
    uuid: `conversation-message:${message.id}`,
    type: 'system',
    systemKind: 'peer_message',
    timestamp: after !== null && secondsOf(after) > seconds ? after : new Date(seconds * 1000).toISOString(),
    blocks: textBlocks(message.text),
    conversationMessage: { direction: 'out', peerName: message.to.name, state: message.state, reason: message.reason },
  };
}

/**
 * The entries to show: received notices replaced, and the sent messages put where they were sent. `closed`: the record is of
 * an earlier conversation, so nothing sent after its end belongs to it.
 */
export function placeMessages(entries: TranscriptEntry[], messages: InlineMessages, { closed }: { closed: boolean }): TranscriptEntry[] {
  const replaced = replaceNotices(entries, messages);
  const times = replaced.flatMap((entry) => (entry.timestamp ? [secondsOf(entry.timestamp)] : []));
  if (times.length === 0) return replaced;
  const first = times[0];
  const last = times[times.length - 1];
  // The sort is stable: two of one second stay in the order they were sent in.
  const sent = messages.sent
    .map((message) => ({ message, seconds: secondsOf(`${message.createdAt.replace(' ', 'T')}Z`) }))
    .filter(({ seconds }) => seconds >= first && (!closed || seconds <= last))
    .sort((a, b) => a.seconds - b.seconds);
  if (sent.length === 0) return replaced;

  const placed: TranscriptEntry[] = [];
  let next = 0;
  let above: string | null = null;
  for (const entry of replaced) {
    const at: string | null = entry.timestamp ?? above;
    // Not between a tool call and its result.
    const isResult = entry.blocks.some((block) => block.kind === 'tool_result');
    while (!isResult && next < sent.length && at !== null && sent[next].seconds < secondsOf(at)) {
      placed.push(sentRow(sent[next].message, sent[next].seconds, above));
      next += 1;
    }
    placed.push(entry);
    above = at;
  }
  return [...placed, ...sent.slice(next).map(({ message, seconds }) => sentRow(message, seconds, above))];
}
