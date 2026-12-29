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

/** What a number and one of its peers have sent each other. */
export interface PeerSummary {
  peerNumber: number;
  count: number;
  countSince: number;
  /** The sender's name on the latest message received from the peer; null when it has sent none. */
  peerName: string | null;
  last: {
    id: string;
    fromNumber: number;
    excerpt: string;
    state: MessageState;
    reason: string | null;
    createdAt: string;
  };
}

interface PeerSummaryRow {
  peer: number;
  count: number;
  count_since: number;
  peer_name: string | null;
  id: string;
  from_number: number;
  excerpt: string;
  state: MessageState;
  reason: string | null;
  created_at: string;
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

  /** The latest messages sent to or by a number, newest first; `peers` and `ids` narrow them, never widen them. */
  listForNumber(number: number, limit: number, only: { peers?: number[]; ids?: string[] } = {}): ConversationMessage[] {
    const conditions = ['(from_number = @number OR to_number = @number)'];
    if (only.peers) {
      conditions.push('(CASE WHEN from_number = @number THEN to_number ELSE from_number END) IN (SELECT value FROM json_each(@peers))');
    }
    // Ids are stored in lower case, so only what is asked for is lowered: a function on the column would leave its index unused.
    if (only.ids) conditions.push('id IN (SELECT lower(value) FROM json_each(@ids))');
    const rows = this.db.prepare(`
      SELECT * FROM conversation_messages WHERE ${conditions.join(' AND ')}
      ORDER BY created_at DESC, rowid DESC LIMIT @limit
    `).all({
      number, limit,
      ...(only.peers && { peers: JSON.stringify(only.peers) }),
      ...(only.ids && { ids: JSON.stringify(only.ids) }),
    }) as MessageRow[];
    return rows.map(toMessage);
  }

  /**
   * Each peer of a number, the one written to or from last first (in the order written). `since` is in the ledger's time
   * form. Only the first `excerptLength` characters of a body are read.
   */
  peerSummaries(number: number, since: string, excerptLength: number): PeerSummary[] {
    const rows = this.db.prepare(`
      WITH mine AS (
        SELECT rowid AS seq, from_number, created_at,
               CASE WHEN from_number = @number THEN to_number ELSE from_number END AS peer
        FROM conversation_messages WHERE from_number = @number OR to_number = @number
      ), peers AS (
        SELECT peer, COUNT(*) AS count, SUM(created_at >= @since) AS count_since, MAX(seq) AS last_seq,
               MAX(CASE WHEN from_number = peer THEN seq END) AS received_seq
        FROM mine GROUP BY peer
      )
      SELECT peers.peer, peers.count, peers.count_since, received.from_name AS peer_name,
             last.id, last.from_number, substr(last.body, 1, @excerptLength) AS excerpt, last.state, last.reason, last.created_at
      FROM peers
      JOIN conversation_messages last ON last.rowid = peers.last_seq
      LEFT JOIN conversation_messages received ON received.rowid = peers.received_seq
      ORDER BY peers.last_seq DESC
    `).all({ number, since, excerptLength }) as PeerSummaryRow[];
    return rows.map((row) => ({
      peerNumber: row.peer, count: row.count, countSince: row.count_since, peerName: row.peer_name,
      last: {
        id: row.id, fromNumber: row.from_number, excerpt: row.excerpt, state: row.state, reason: row.reason,
        createdAt: row.created_at,
      },
    }));
  }

  /** The sender's name on the latest message a number has sent to another; null when it has sent none. */
  lastSentName(fromNumber: number, toNumber: number): string | null {
    const row = this.db.prepare(
      'SELECT from_name FROM conversation_messages WHERE from_number = ? AND to_number = ? ORDER BY rowid DESC LIMIT 1',
    ).get(fromNumber, toNumber) as { from_name: string } | undefined;
    return row?.from_name ?? null;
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
