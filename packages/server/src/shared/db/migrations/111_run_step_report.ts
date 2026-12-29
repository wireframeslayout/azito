import type Database from 'better-sqlite3';

export const version = 111;
export const description = 'run_steps: the report of a step; sessions: the conversations of steps and their last result';

export function up(db: Database.Database): void {
  db.exec(`
    ALTER TABLE run_steps ADD COLUMN report TEXT;
    ALTER TABLE run_steps ADD COLUMN report_code TEXT;
    ALTER TABLE run_steps ADD COLUMN report_turn TEXT;
    ALTER TABLE run_steps ADD COLUMN told_question_id TEXT;
    ALTER TABLE run_steps ADD COLUMN asked_again INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE run_steps ADD COLUMN note TEXT;
    ALTER TABLE sessions ADD COLUMN for_step INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN last_result TEXT;
    ALTER TABLE sessions ADD COLUMN schedules_left INTEGER NOT NULL DEFAULT 0;
  `);
}
