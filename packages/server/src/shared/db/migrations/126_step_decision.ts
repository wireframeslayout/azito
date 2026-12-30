import type Database from 'better-sqlite3';

export const version = 126;
export const description = 'run_steps: the answer ID a confirmation or a question was decided with';

export function up(db: Database.Database): void {
  // The ID of the held answer that decided, so that the same one is taken once.
  db.exec('ALTER TABLE run_steps ADD COLUMN decision_answer_id TEXT');
}
