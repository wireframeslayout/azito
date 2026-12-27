import type { SqliteDatabase } from '../../shared/db/Database';
import type { ConversationMessage, MessageState } from './ConversationMessage';

interface MessageRow {
  id: string;
  thread_id: string;
  reply_to: string | null;
  from_number: number;
  to_number: number;
  from_name: string;
  body: string;
  notice_id: string;
  state: MessageState;
  reason: string | null;
  created_at: string;
  notified_at: string | null;
  read_at: string | null;
}

function toMessage(row: MessageRow): ConversationMessage {
  return {
    id: row.id, threadId: row.thread_id, replyTo: row.reply_to, fromNumber: row.from_number, toNumber: row.to_number,
    fromName: row.from_name, body: row.body, noticeId: row.notice_id, state: row.state, reason: row.reason,
    createdAt: row.created_at, notifiedAt: row.notified_at, readAt: row.read_at,
  };
}

/** The ledger of messages between conversations. */
export class SqliteMessageRepository {
  constructor(private readonly db: SqliteDatabase) {}

  insert(message: Omit<ConversationMessage, 'createdAt' | 'notifiedAt' | 'readAt'>): ConversationMessage {
    this.db.prepare(`
      INSERT INTO conversation_messages (id, thread_id, reply_to, from_number, to_number, from_name, body, notice_id, state, reason)
      VALUES (@id, @threadId, @replyTo, @fromNumber, @toNumber, @fromName, @body, @noticeId, @state, @reason)
    `).run(message);
    return this.findById(message.id)!;
  }

  findById(id: string): ConversationMessage | null {
    const row = this.db.prepare('SELECT * FROM conversation_messages WHERE id = ?').get(id) as MessageRow | undefined;
    return row ? toMessage(row) : null;
  }

  /** Whether a command ID is the notice of a message (its text is shown as a message from another conversation). */
  isNotice(commandId: string): boolean {
    return this.db.prepare('SELECT 1 FROM conversation_messages WHERE notice_id = ?').get(commandId) !== undefined;
  }

  /** Every message still to be delivered, oldest first. */
  pending(): ConversationMessage[] {
    return (this.db.prepare("SELECT * FROM conversation_messages WHERE state = 'pending' ORDER BY rowid").all() as MessageRow[]).map(toMessage);
  }

  hasPendingFor(number: number): boolean {
    return this.db.prepare("SELECT 1 FROM conversation_messages WHERE to_number = ? AND state = 'pending' LIMIT 1").get(number) !== undefined;
  }

  markNotified(id: string): void {
    this.db.prepare("UPDATE conversation_messages SET state = 'notified', notified_at = datetime('now'), reason = NULL WHERE id = ? AND state = 'pending'").run(id);
  }

  setReason(id: string, reason: string): void {
    this.db.prepare("UPDATE conversation_messages SET reason = ? WHERE id = ? AND state = 'pending'").run(reason, id);
  }

  markFailed(id: string, reason: string): void {
    this.db.prepare("UPDATE conversation_messages SET state = 'failed', reason = ? WHERE id = ? AND state = 'pending'").run(reason, id);
  }

  markRead(id: string): void {
    this.db.prepare("UPDATE conversation_messages SET state = 'read', read_at = datetime('now') WHERE id = ? AND state = 'notified'").run(id);
  }

  /** The latest messages sent to or by a number, newest first. */
  listForNumber(number: number, limit: number): ConversationMessage[] {
    const rows = this.db.prepare(`
      SELECT * FROM conversation_messages WHERE from_number = ? OR to_number = ?
      ORDER BY created_at DESC, rowid DESC LIMIT ?
    `).all(number, number, limit) as MessageRow[];
    return rows.map(toMessage);
  }
}
