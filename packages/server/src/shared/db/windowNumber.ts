import type Database from 'better-sqlite3';

/**
 * The next window number, shared by windows and chats. Windows take it from `sqlite_sequence` through their
 * AUTOINCREMENT id; incrementing the same row here keeps both sequences one and never hands out a number twice.
 */
export function takeWindowNumber(db: Database.Database): number {
  const row = db.prepare("UPDATE sqlite_sequence SET seq = seq + 1 WHERE name = 'windows' RETURNING seq").get() as { seq: number } | undefined;
  if (row) return row.seq;
  db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('windows', 1)").run();
  return 1;
}
