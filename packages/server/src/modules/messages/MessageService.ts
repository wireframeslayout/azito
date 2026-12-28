import { randomUUID } from 'crypto';
import type { SessionView } from '../sessions/SessionService';
import {
  MESSAGE_BODY_MAX, MESSAGE_NOTICE_TEXT, MessageError,
  formatNumber, parseNumber, type MessageListItem, type MessagePeer, type MessageReadView, type MessageSent,
} from './ConversationMessage';
import { Conversations, type ConversationTarget } from './Conversations';
import type { SqliteMessageRepository } from './SqliteMessageRepository';

export interface MessageServiceDeps {
  repo: SqliteMessageRepository;
  conversations: Conversations;
  /** Prompts delivery of what was written; not waited for. */
  nudge(): void;
  /** The open conversations with their activity, for `message_peers`. */
  listSessions(): SessionView[];
}

type SessionTarget = Extract<ConversationTarget, { kind: 'session' }>;

const LIST_LIMIT = 100;

/** Writing, reading and replying to messages between conversations. Sending only writes the ledger; delivery is separate. */
export class MessageService {
  constructor(private readonly deps: MessageServiceDeps) {}

  /** The other chats that accept messages, with the number to send to. */
  peers(sessionId: number): MessagePeer[] {
    const from = this.requireSession(sessionId);
    if (!this.deps.conversations.isEnabled(from)) return [];
    const activity = new Map(this.deps.listSessions().map((view) => [view.id, view.activity]));
    const peers: MessagePeer[] = [];
    for (const row of this.deps.conversations.enabledPeers(from.id)) {
      const seen = activity.get(row.sessionId);
      if (seen === undefined) continue;
      const number = formatNumber(row.number);
      peers.push({ number, name: row.title ?? number, project: row.project, activity: seen });
    }
    return peers;
  }

  /** Writes a message to another conversation. The same `id` is accepted once, with the same content. */
  send(fromSessionId: number, input: { id?: string; to: string; text: string }): MessageSent {
    const from = this.sessionOf(fromSessionId);
    const toNumber = parseNumber(input.to);
    if (toNumber === null) throw new MessageError(400, 'invalid_number', 'A conversation number is written like W-41');
    // Before any refusal, even resolving the target: a message that was written down is answered as that, whatever
    // has become of either conversation since. A sender takes a refusal to mean that nothing has its message.
    const known = this.knownDuplicate(input.id, {
      fromNumber: from.number, requestedToNumber: toNumber, body: input.text, replyTo: null,
    });
    if (known) return known;
    const to = this.deps.conversations.resolveNumber(toNumber);
    if (!to || (to.kind === 'session' && to.archivedAt !== null) || from.archivedAt !== null) {
      throw new MessageError(404, 'conversation_not_found', 'No such conversation');
    }
    this.assertBody(input.text);
    if (to.kind === 'session' && to.id === from.id) throw new MessageError(400, 'to_self', 'A conversation cannot send a message to itself');
    if (!this.deps.conversations.isEnabled(from) || !this.deps.conversations.isEnabled(to)) {
      throw new MessageError(409, 'messaging_off', 'Messaging is off for this conversation');
    }
    return this.write(from, to, { id: input.id, text: input.text, replyTo: null, threadId: null, requestedToNumber: toNumber });
  }

  /** Replies to a message sent to this conversation: it goes to the sender, in the same exchange. */
  reply(fromSessionId: number, messageId: string, input: { id?: string; text: string }): MessageSent {
    const from = this.sessionOf(fromSessionId);
    const original = this.deps.repo.findById(messageId);
    if (!original || original.toNumber !== from.number) {
      throw new MessageError(404, 'message_not_found', 'No such message for this conversation');
    }
    const known = this.knownDuplicate(input.id, {
      fromNumber: from.number, requestedToNumber: original.fromNumber, body: input.text, replyTo: original.id,
    });
    if (known) return known;
    const to = this.deps.conversations.resolveNumber(original.fromNumber);
    if (!to || (to.kind === 'session' && to.archivedAt !== null) || from.archivedAt !== null) {
      throw new MessageError(404, 'conversation_not_found', 'The sender\'s conversation is gone');
    }
    this.assertBody(input.text);
    if (to.kind === 'session' && to.id === from.id) throw new MessageError(400, 'to_self', 'A conversation cannot send a message to itself');
    if (!this.deps.conversations.isEnabled(from) || !this.deps.conversations.isEnabled(to)) {
      throw new MessageError(409, 'messaging_off', 'Messaging is off for this conversation');
    }
    return this.write(from, to, { id: input.id, text: input.text, replyTo: original.id, threadId: original.threadId, requestedToNumber: original.fromNumber });
  }

  /** Reads a message sent to this conversation. The first read marks it read. */
  read(readerSessionId: number, messageId: string): MessageReadView {
    const reader = this.requireSession(readerSessionId);
    let row = this.deps.repo.findById(messageId);
    if (!row || row.toNumber !== reader.number) {
      throw new MessageError(404, 'message_not_found', 'No such message for this conversation');
    }
    if (row.state === 'pending' || row.state === 'notified' || row.state === 'failed') {
      this.deps.repo.markRead(row.id);
      row = this.deps.repo.findById(row.id)!;
    }
    return {
      id: row.id,
      from: { number: formatNumber(row.fromNumber), name: row.fromName },
      sentAt: row.createdAt,
      replyTo: row.replyTo,
      notice: MESSAGE_NOTICE_TEXT,
      text: row.body,
    };
  }

  /** The latest messages sent to or by a numbered conversation, newest first (operator API). */
  list(numberText: string): MessageListItem[] {
    const target = this.resolveNumber(numberText);
    return this.deps.repo.listForNumber(target.number, LIST_LIMIT).map((row) => ({
      id: row.id,
      threadId: row.threadId,
      replyTo: row.replyTo,
      from: { number: formatNumber(row.fromNumber), name: row.fromName },
      to: { number: formatNumber(row.toNumber) },
      text: row.body,
      state: row.state,
      reason: row.reason,
      createdAt: row.createdAt,
      notifiedAt: row.notifiedAt,
      readAt: row.readAt,
    }));
  }

  /** Turns messaging on or off for a numbered chat or terminal window. */
  setEnabled(numberText: string, enabled: boolean): { number: string; enabled: boolean } {
    const target = this.resolveNumber(numberText);
    this.deps.conversations.setEnabled(target, enabled);
    if (enabled) this.deps.nudge();
    return { number: formatNumber(target.number), enabled };
  }

  private knownDuplicate(
    id: string | undefined,
    expected: { fromNumber: number; requestedToNumber: number; body: string; replyTo: string | null },
  ): MessageSent | null {
    if (id === undefined) return null;
    const known = this.deps.repo.findById(id);
    if (!known) return null;
    if (known.fromNumber === expected.fromNumber && known.requestedToNumber === expected.requestedToNumber
      && known.body === expected.body && known.replyTo === expected.replyTo) {
      return { id: known.id, state: known.state };
    }
    throw new MessageError(409, 'id_reused', 'This message ID was used for another message');
  }

  private assertBody(text: string): void {
    if (typeof text !== 'string' || text.length < 1 || text.length > MESSAGE_BODY_MAX) {
      throw new MessageError(400, 'invalid_body', `A message is 1 to ${MESSAGE_BODY_MAX} characters`);
    }
  }

  private write(
    from: SessionTarget,
    to: ConversationTarget,
    input: { id?: string; text: string; replyTo: string | null; threadId: string | null; requestedToNumber: number },
  ): MessageSent {
    const id = input.id ?? randomUUID();
    this.deps.repo.insert({
      id,
      threadId: input.threadId ?? id,
      replyTo: input.replyTo,
      fromNumber: from.number,
      toNumber: to.number,
      requestedToNumber: input.requestedToNumber,
      fromName: from.title ?? formatNumber(from.number),
      body: input.text,
      noticeId: randomUUID(),
      state: 'pending',
      reason: null,
    });
    this.deps.nudge();
    return { id, state: 'pending' };
  }

  private sessionOf(sessionId: number): SessionTarget {
    const target = this.deps.conversations.resolveSession(sessionId);
    if (!target) throw new MessageError(404, 'conversation_not_found', 'No such conversation');
    return target;
  }

  private requireSession(sessionId: number): SessionTarget {
    const target = this.sessionOf(sessionId);
    if (target.archivedAt !== null) throw new MessageError(404, 'conversation_not_found', 'No such conversation');
    return target;
  }

  private resolveNumber(numberText: string): ConversationTarget {
    const number = parseNumber(numberText);
    if (number === null) throw new MessageError(400, 'invalid_number', 'A conversation number is written like W-41');
    const target = this.deps.conversations.resolveNumber(number);
    if (!target || (target.kind === 'session' && target.archivedAt !== null)) {
      throw new MessageError(404, 'conversation_not_found', 'No such conversation');
    }
    return target;
  }
}

