import { randomUUID } from 'crypto';
import type { SessionView } from '../sessions/SessionService';
import {
  MESSAGE_BODY_MAX, MESSAGE_NOTICE_TEXT, MessageError,
  formatNumber, parseNumber,
  type ConversationIdentity, type MessageInboxItem, type MessageListItem, type MessageOverviewPeer, type MessagePeer, type MessageReadView,
  type MessageSent, type MessageSentDetails, type MessagesOverview,
} from './ConversationMessage';
import { harnessOf, type AgentHarness } from '../../shared/terminalMessaging';
import { Conversations, isOnlyForwarded, type ConversationTarget } from './Conversations';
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
const INBOX_LIMIT = 50;
const EXCERPT_LENGTH = 120;

/** Writing, reading and replying to messages between conversations. Sending only writes the ledger; delivery is separate. */
export class MessageService {
  constructor(private readonly deps: MessageServiceDeps) {}

  /** The other conversations that accept messages, with the number to send to (MCP: the key names the sender). */
  peers(sessionId: number): MessagePeer[] {
    const from = this.requireSession(sessionId);
    return this.peersForTarget(from);
  }

  /** The other conversations that accept messages from a numbered conversation (including a terminal window). */
  peersByNumber(asText: string): MessagePeer[] {
    return this.peersForTarget(this.requireNumberTarget(asText));
  }

  /** Writes a message to another conversation (MCP: the key names the sender). */
  send(fromSessionId: number, input: { id?: string; to: string; text: string }): MessageSent {
    return this.sentOnly(this.sendForTarget(this.sessionOf(fromSessionId), input));
  }

  /** Writes a message from a numbered conversation; returns the canonical numbers and length for the audit record. */
  sendByNumber(fromText: string, input: { id?: string; to: string; text: string }): MessageSentDetails {
    return this.sendForTarget(this.targetFromText(fromText), input);
  }

  /** Replies to a message sent to this conversation (MCP: the key names the sender). */
  reply(fromSessionId: number, messageId: string, input: { id?: string; text: string }): MessageSent {
    return this.sentOnly(this.replyForTarget(this.sessionOf(fromSessionId), messageId, input));
  }

  /** Replies from a numbered conversation; returns the canonical numbers and length for the audit record. */
  replyByNumber(fromText: string, messageId: string, input: { id?: string; text: string }): MessageSentDetails {
    return this.replyForTarget(this.targetFromText(fromText), messageId, input);
  }

  /** Reads a message sent to this conversation. The first read marks it read. */
  read(readerSessionId: number, messageId: string): MessageReadView {
    return this.readForTarget(this.requireSession(readerSessionId), messageId);
  }

  /** Reads a message sent to a numbered conversation (including a terminal window). */
  readByNumber(asText: string, messageId: string): MessageReadView {
    return this.readForTarget(this.requireNumberTarget(asText), messageId);
  }

  /** The unread messages sent to a numbered conversation, newest first (operator API). Never includes the body. */
  inbox(numberText: string): MessageInboxItem[] {
    const target = this.requireNumberTarget(numberText);
    return this.deps.repo.unreadForNumber(target.number, INBOX_LIMIT).map((row) => ({
      id: row.id,
      from: { number: formatNumber(row.fromNumber), name: row.fromName },
      sentAt: row.createdAt,
    }));
  }

  /**
   * The latest messages sent to or by a numbered conversation, newest first (operator API). `with` narrows them to one
   * peer and `ids` to those messages. An archived conversation can be read; nothing is marked read.
   */
  list(numberText: string, only: { with?: string; ids?: string[] } = {}): MessageListItem[] {
    const target = this.targetFromText(numberText);
    const rows = this.deps.repo.listForNumber(target.number, LIST_LIMIT, {
      ...(only.with !== undefined && { peers: this.peerNumbers(only.with) }),
      ...(only.ids !== undefined && { ids: only.ids }),
    });
    const names = new Map<number, string>();
    const nameOfReceiver = (number: number, fromNumber: number): string => {
      let name = names.get(number);
      if (name === undefined) {
        const found = this.deps.conversations.resolveNumber(number);
        name = this.currentName(number, found, () => this.deps.repo.lastSentName(number, fromNumber));
        names.set(number, name);
      }
      return name;
    };
    return rows.map((row) => ({
      id: row.id,
      threadId: row.threadId,
      replyTo: row.replyTo,
      from: { number: formatNumber(row.fromNumber), name: row.fromName },
      to: { number: formatNumber(row.toNumber), name: nameOfReceiver(row.toNumber, row.fromNumber) },
      direction: row.fromNumber === target.number ? 'out' : 'in',
      text: row.body,
      state: row.state,
      reason: this.shownReason(row.reason, row.toNumber),
      createdAt: row.createdAt,
      notifiedAt: row.notifiedAt,
      readAt: row.readAt,
    }));
  }

  /** Who a numbered conversation has been writing with (operator API). `since`: the start of the viewer's day. */
  overview(numberText: string, since: string): MessagesOverview {
    const target = this.targetFromText(numberText);
    const written = parseNumber(numberText)!;
    // A window whose conversation was taken: its screen has no messaging, and does not show the chat's.
    if (isOnlyForwarded(target, written)) {
      return { number: formatNumber(written), available: false, enabled: false, wakes: false, harness: null, asksPermission: null, countSince: 0, peers: [] };
    }
    const summaries = this.deps.repo.peerSummaries(target.number, toLedgerStart(since), EXCERPT_LENGTH);
    const peers = summaries.map((summary): MessageOverviewPeer => {
      const peer = this.deps.conversations.resolveNumber(summary.peerNumber);
      return {
        number: formatNumber(summary.peerNumber),
        name: this.currentName(summary.peerNumber, peer, () => summary.peerName),
        harness: peer && this.harnessOfTarget(peer),
        exists: peer !== null && !this.isArchived(peer),
        count: summary.count,
        last: {
          id: summary.last.id,
          direction: summary.last.fromNumber === target.number ? 'out' : 'in',
          excerpt: summary.last.excerpt.replace(/\r\n|\r|\n/g, ' '),
          state: summary.last.state,
          reason: this.shownReason(summary.last.reason, summary.last.fromNumber === target.number ? summary.peerNumber : target.number),
          createdAt: summary.last.createdAt,
        },
      };
    });
    return {
      number: formatNumber(target.number),
      available: target.kind === 'session' ? target.archivedAt === null : target.canMessage,
      enabled: this.deps.conversations.isEnabled(target),
      wakes: this.wakes(target),
      harness: this.harnessOfTarget(target),
      asksPermission: target.kind === 'session' ? target.asksPermission : null,
      countSince: summaries.reduce((total, summary) => total + summary.countSince, 0),
      peers,
    };
  }

  /** Turns messaging on or off for a numbered chat or terminal window. */
  setEnabled(numberText: string, enabled: boolean): { number: string; enabled: boolean; restartNeeded: boolean } {
    const target = this.requireNumberTarget(numberText);
    if (isOnlyForwarded(target, parseNumber(numberText)!)) throw movedError(target);
    const wasEnabled = this.deps.conversations.isEnabled(target);
    this.deps.conversations.setEnabled(target, enabled);
    if (enabled) this.deps.nudge();
    // Claude Code reads the messaging setting only when it starts (`--settings`); Codex takes notices through `codex queue` as it runs.
    const isTerminalConversation = target.kind === 'window' || target.windowId !== null;
    return { number: formatNumber(target.number), enabled, restartNeeded: enabled && !wasEnabled && isTerminalConversation && target.wakePath === 'claude_socket' };
  }

  /** The conversation at a window (a pane's window), as `whoami` names it. A CLI window maps to its chat. */
  whoami(windowId: number): ConversationIdentity {
    const target = this.deps.conversations.atWindow(windowId);
    // Reached only as the number of a window that is gone: what runs there now is not that conversation.
    if (target && isOnlyForwarded(target, windowId)) throw movedError(target);
    if (!target || this.isArchived(target)) throw new MessageError(404, 'conversation_not_found', 'No conversation at this pane');
    const number = formatNumber(target.number);
    return {
      number,
      kind: target.kind === 'session' ? 'chat' : 'terminal',
      name: this.nameOf(target) ?? number,
      project: target.project,
      enabled: this.deps.conversations.isEnabled(target),
    };
  }

  private peersForTarget(from: ConversationTarget): MessagePeer[] {
    if (!this.deps.conversations.isEnabled(from)) return [];
    const activity = new Map(this.deps.listSessions().map((view) => [view.id, view.activity]));
    const peers: MessagePeer[] = [];
    for (const row of this.deps.conversations.enabledPeers(from)) {
      const number = formatNumber(row.number);
      const name = row.title ?? number;
      if (row.kind === 'terminal') {
        peers.push({ number, kind: 'terminal', name, project: row.project, activity: null, harness: row.harness, wakes: row.wakes });
        continue;
      }
      const seen = row.sessionId === null ? undefined : activity.get(row.sessionId);
      if (seen === undefined) continue;
      peers.push({ number, kind: 'chat', name, project: row.project, activity: seen, harness: row.harness, wakes: row.wakes });
    }
    return peers;
  }

  /** The numbers a peer's messages may be under: as written, and the chat's when it is a CLI window's. */
  private peerNumbers(text: string): number[] {
    const written = parseNumber(text);
    if (written === null) throw new MessageError(400, 'invalid_number', 'A conversation number is written like W-41');
    const canonical = this.deps.conversations.resolveNumber(written)?.number;
    return canonical === undefined || canonical === written ? [written] : [written, canonical];
  }

  /** A conversation's name now; for one that is gone, the name it last wrote under. */
  private currentName(number: number, target: ConversationTarget | null, lastSentName: () => string | null): string {
    if (target) return this.nameOf(target) ?? formatNumber(number);
    return lastSentName() ?? formatNumber(number);
  }

  private harnessOfTarget(target: ConversationTarget): AgentHarness | null {
    return target.kind === 'session' ? 'claude' : harnessOf(target.workerType);
  }

  private sendForTarget(from: ConversationTarget, input: { id?: string; to: string; text: string }): MessageSentDetails {
    const id = input.id?.toLowerCase();
    const toNumber = parseNumber(input.to);
    if (toNumber === null) throw new MessageError(400, 'invalid_number', 'A conversation number is written like W-41');
    // Before any refusal, even resolving the target: a message that was written down is answered as that, whatever
    // has become of either conversation since. A sender takes a refusal to mean that nothing has its message.
    const known = this.knownDuplicate(id, {
      fromNumber: from.number, requestedToNumber: toNumber, body: input.text, replyTo: null,
    });
    if (known) {
      return {
        id: known.id, state: known.state, fromNumber: from.number, toNumber: known.toNumber,
        textLength: input.text.length, created: false, wakes: this.wakesForNumber(known.toNumber),
      };
    }
    const to = this.deps.conversations.resolveNumber(toNumber);
    if (!to || this.isArchived(to) || this.isArchived(from)) {
      throw new MessageError(404, 'conversation_not_found', 'No such conversation');
    }
    this.assertBody(input.text);
    if (to.number === from.number) throw new MessageError(400, 'to_self', 'A conversation cannot send a message to itself');
    if (!this.deps.conversations.isEnabled(from) || !this.deps.conversations.isEnabled(to)) {
      throw new MessageError(409, 'messaging_off', 'Messaging is off for this conversation');
    }
    return this.write(from, to, { id, text: input.text, replyTo: null, threadId: null, requestedToNumber: toNumber });
  }

  private replyForTarget(from: ConversationTarget, messageId: string, input: { id?: string; text: string }): MessageSentDetails {
    const id = input.id?.toLowerCase();
    const original = this.deps.repo.findById(messageId);
    if (!original || original.toNumber !== from.number) {
      throw new MessageError(404, 'message_not_found', 'No such message for this conversation');
    }
    const known = this.knownDuplicate(id, {
      fromNumber: from.number, requestedToNumber: original.fromNumber, body: input.text, replyTo: original.id,
    });
    if (known) {
      return {
        id: known.id, state: known.state, fromNumber: from.number, toNumber: known.toNumber,
        textLength: input.text.length, created: false, wakes: this.wakesForNumber(known.toNumber),
      };
    }
    const to = this.deps.conversations.resolveNumber(original.fromNumber);
    if (!to || this.isArchived(to) || this.isArchived(from)) {
      throw new MessageError(404, 'conversation_not_found', 'The sender\'s conversation is gone');
    }
    this.assertBody(input.text);
    if (to.number === from.number) throw new MessageError(400, 'to_self', 'A conversation cannot send a message to itself');
    if (!this.deps.conversations.isEnabled(from) || !this.deps.conversations.isEnabled(to)) {
      throw new MessageError(409, 'messaging_off', 'Messaging is off for this conversation');
    }
    return this.write(from, to, { id, text: input.text, replyTo: original.id, threadId: original.threadId, requestedToNumber: original.fromNumber });
  }

  private readForTarget(reader: ConversationTarget, messageId: string): MessageReadView {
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

  private knownDuplicate(
    id: string | undefined,
    expected: { fromNumber: number; requestedToNumber: number; body: string; replyTo: string | null },
  ): { id: string; state: MessageSent['state']; toNumber: number } | null {
    if (id === undefined) return null;
    const known = this.deps.repo.findById(id);
    if (!known) return null;
    if (known.fromNumber === expected.fromNumber && this.numberNow(known.requestedToNumber) === this.numberNow(expected.requestedToNumber)
      && known.body === expected.body && known.replyTo === expected.replyTo) {
      return { id: known.id, state: known.state, toNumber: known.toNumber };
    }
    throw new MessageError(409, 'id_reused', 'This message ID was used for another message');
  }

  /** The number a written number stands for today; a conversation that is gone keeps the written one. */
  private numberNow(number: number): number {
    return this.deps.conversations.resolveNumber(number)?.number ?? number;
  }

  private assertBody(text: string): void {
    if (typeof text !== 'string' || text.length < 1 || text.length > MESSAGE_BODY_MAX) {
      throw new MessageError(400, 'invalid_body', `A message is 1 to ${MESSAGE_BODY_MAX} characters`);
    }
  }

  private write(
    from: ConversationTarget,
    to: ConversationTarget,
    input: { id?: string; text: string; replyTo: string | null; threadId: string | null; requestedToNumber: number },
  ): MessageSentDetails {
    const id = input.id ?? randomUUID();
    this.deps.repo.insert({
      id,
      threadId: input.threadId ?? id,
      replyTo: input.replyTo,
      fromNumber: from.number,
      toNumber: to.number,
      requestedToNumber: input.requestedToNumber,
      fromName: this.nameOf(from) ?? formatNumber(from.number),
      body: input.text,
      noticeId: randomUUID(),
      state: 'pending',
      reason: null,
    });
    this.deps.nudge();
    return {
      id, state: 'pending', fromNumber: from.number, toNumber: to.number,
      textLength: input.text.length, created: true, wakes: this.wakes(to),
    };
  }

  private sentOnly(details: MessageSentDetails): MessageSent {
    return { id: details.id, state: details.state, wakes: details.wakes };
  }

  /** The ledger keeps that it was unread in a terminal; of a recipient that has left that terminal, only that it is unread is said. */
  private shownReason(reason: string | null, recipient: number): string | null {
    if (reason !== 'unread_in_terminal') return reason;
    const target = this.deps.conversations.resolveNumber(recipient);
    return target?.kind === 'session' && target.windowId === null ? 'unread_moved' : reason;
  }

  /** Whether a notice reaches this conversation by itself; false when its agent reads from the inbox instead. */
  private wakes(target: ConversationTarget): boolean {
    if (target.kind === 'session' && target.windowId === null) return true;
    return target.wakePath !== null;
  }

  private wakesForNumber(number: number): boolean {
    const target = this.deps.conversations.resolveNumber(number);
    return target !== null && this.wakes(target);
  }

  private isArchived(target: ConversationTarget): boolean {
    return target.kind === 'session' && target.archivedAt !== null;
  }

  private nameOf(target: ConversationTarget): string | null {
    return target.kind === 'session' ? target.title : target.label;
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

  private targetFromText(text: string): ConversationTarget {
    const number = parseNumber(text);
    if (number === null) throw new MessageError(400, 'invalid_number', 'A conversation number is written like W-41');
    const target = this.deps.conversations.resolveNumber(number);
    if (!target) throw new MessageError(404, 'conversation_not_found', 'No such conversation');
    return target;
  }

  private requireNumberTarget(numberText: string): ConversationTarget {
    const target = this.targetFromText(numberText);
    if (this.isArchived(target)) throw new MessageError(404, 'conversation_not_found', 'No such conversation');
    return target;
  }
}

const movedError = (target: ConversationTarget): MessageError => (
  new MessageError(404, 'conversation_moved', `This window's conversation moved to the chat ${formatNumber(target.number)}`)
);

/**
 * The first second of the ledger's times (UTC, `YYYY-MM-DD HH:MM:SS`) at or after an ISO 8601 time. A fraction is read
 * from the text: `Date` drops what is finer than a millisecond.
 */
function toLedgerStart(time: string): string {
  const second = Math.floor(Date.parse(time) / 1000) + (/\.\d*[1-9]/.test(time) ? 1 : 0);
  return new Date(second * 1000).toISOString().slice(0, 19).replace('T', ' ');
}
