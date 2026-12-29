import type { SqliteDatabase } from '../../shared/db/Database';
import type { ConversationMessage, MessageState, NotifiedVia } from './ConversationMessage';

interface MessageRow {
  id: string;
  thread_id: string;
  reply_to: string | null;
  from_number: number;
  to_number: number;
  requested_to_number: number;
  from_name: string;
  body: string;
  notice_id: string;
  state: MessageState;
  reason: string | null;
  created_at: string;
  notified_at: string | null;
  notified_via: string | null;
  read_at: string | null;
}

function toMessage(row: MessageRow): ConversationMessage {
  return {
    id: row.id, threadId: row.thread_id, replyTo: row.reply_to, fromNumber: row.from_number, toNumber: row.to_number,
    requestedToNumber: row.requested_to_number, fromName: row.from_name, body: row.body, noticeId: row.notice_id, state: row.state, reason: row.reason,
    createdAt: row.created_at, notifiedAt: row.notified_at, notifiedVia: row.notified_via as NotifiedVia | null, readAt: row.read_at,
  };
}

/** The ledger of messages between conversations. */
export class SqliteMessageRepository {
  constructor(private readonly db: SqliteDatabase) {}

  insert(message: Omit<ConversationMessage, 'createdAt' | 'notifiedAt' | 'notifiedVia' | 'readAt'>): ConversationMessage {
    this.db.prepare(`
      INSERT INTO conversation_messages (id, thread_id, reply_to, from_number, to_number, requested_to_number, from_name, body, notice_id, state, reason)
      VALUES (@id, @threadId, @replyTo, @fromNumber, @toNumber, @requestedToNumber, @fromName, @body, @noticeId, @state, @reason)
    `).run(message);
    return this.findById(message.id)!;
  }

  findById(id: string): ConversationMessage | null {
    const row = this.db.prepare('SELECT * FROM conversation_messages WHERE id = ?').get(id) as MessageRow | undefined;
    return row ? toMessage(row) : null;
  }

  /** Every message still to be delivered, oldest first. */
  pending(): ConversationMessage[] {
    return (this.db.prepare("SELECT * FROM conversation_messages WHERE state = 'pending' ORDER BY rowid").all() as MessageRow[]).map(toMessage);
  }

  hasPendingFor(number: number): boolean {
    return this.db.prepare("SELECT 1 FROM conversation_messages WHERE to_number = ? AND state = 'pending' LIMIT 1").get(number) !== undefined;
  }

  /** Records that the notice was handed over; false when the row was no longer pending (or could not be written). */
  markNotified(id: string, via: NotifiedVia): boolean {
    const result = this.db.prepare(
      "UPDATE conversation_messages SET state = 'notified', notified_at = datetime('now'), notified_via = ?, reason = NULL WHERE id = ? AND state = 'pending'",
    ).run(via, id);
    return result.changes > 0;
  }

  setReason(id: string, reason: string): void {
    this.db.prepare("UPDATE conversation_messages SET reason = ? WHERE id = ? AND state = 'pending'").run(reason, id);
  }

  markFailed(id: string, reason: string): void {
    this.db.prepare("UPDATE conversation_messages SET state = 'failed', reason = ? WHERE id = ? AND state = 'pending'").run(reason, id);
  }

  markRead(id: string): void {
    this.db.prepare("UPDATE conversation_messages SET state = 'read', reason = NULL, read_at = datetime('now') WHERE id = ? AND state IN ('pending', 'notified', 'failed')").run(id);
  }

  /** Terminal-notified messages that still carry no reason, oldest first (the unread watch looks at these). */
  notifiedUnread(): ConversationMessage[] {
    return (this.db.prepare(
      "SELECT * FROM conversation_messages WHERE state = 'notified' AND notified_via = 'terminal' AND reason IS NULL ORDER BY notified_at, rowid",
    ).all() as MessageRow[]).map(toMessage);
  }

  /** Marks a still-notified message unread for 60 s in the terminal; never touches a read, failed or already explained row. */
  markUnreadInTerminal(id: string): void {
    this.db.prepare("UPDATE conversation_messages SET reason = 'unread_in_terminal' WHERE id = ? AND state = 'notified' AND reason IS NULL").run(id);
  }

  /** The latest messages sent to or by a number, newest first. */
  listForNumber(number: number, limit: number): ConversationMessage[] {
    const rows = this.db.prepare(`
      SELECT * FROM conversation_messages WHERE from_number = ? OR to_number = ?
      ORDER BY created_at DESC, rowid DESC LIMIT ?
    `).all(number, number, limit) as MessageRow[];
    return rows.map(toMessage);
  }

  /** The unread messages sent to a number, newest first. */
  unreadForNumber(number: number, limit: number): ConversationMessage[] {
    const rows = this.db.prepare(`
      SELECT * FROM conversation_messages WHERE to_number = ? AND read_at IS NULL
      ORDER BY created_at DESC, rowid DESC LIMIT ?
    `).all(number, limit) as MessageRow[];
    return rows.map(toMessage);
  }
}
