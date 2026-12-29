import type Database from 'better-sqlite3';

export const version = 123;
export const description = 'Answer IDs of wiki proposals and run decisions, and who gave a held answer';

export function up(db: Database.Database): void {
  // Only columns: the ID of the held answer that decided, so that the same one is taken once, and who gave an answer.
  db.exec('ALTER TABLE wiki_proposals ADD COLUMN answer_id TEXT');
  db.exec('ALTER TABLE runs ADD COLUMN decision_answer_id TEXT');
  db.exec('ALTER TABLE held_answers ADD COLUMN actor_class TEXT');
  db.exec('ALTER TABLE held_answers ADD COLUMN actor_id INTEGER');
}
