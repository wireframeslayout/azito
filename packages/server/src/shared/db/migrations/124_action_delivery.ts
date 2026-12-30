import type Database from 'better-sqlite3';

export const version = 124;
export const description = 'Actions: why an answer has not reached its conversation, and the order of the answers';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE actions ADD COLUMN delivery_reason TEXT');
  // `answered_at` is to the second: two answers of one second keep their order by this.
  db.exec('ALTER TABLE actions ADD COLUMN answer_seq INTEGER');
  // The message that carries the answer, once it is another than the answer's own (a cut-off one gone on with).
  db.exec('ALTER TABLE actions ADD COLUMN delivery_command_id TEXT');
}
