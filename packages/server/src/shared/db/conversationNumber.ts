import type Database from 'better-sqlite3';

/**
 * Puts the messages of one conversation number under another, when a terminal window's conversation becomes a chat (and
 * back, when the move is refused). `requested_to_number` stays: it is what the sender wrote.
 */
export function moveLedgerNumber(db: Database.Database, from: number, to: number): void {
  db.prepare('UPDATE conversation_messages SET from_number = ? WHERE from_number = ?').run(to, from);
  db.prepare('UPDATE conversation_messages SET to_number = ? WHERE to_number = ?').run(to, from);
}
