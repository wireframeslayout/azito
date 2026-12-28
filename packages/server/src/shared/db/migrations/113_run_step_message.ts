import type Database from 'better-sqlite3';

export const version = 113;
export const description = 'run_steps: the message of a step, kept until its conversation has it';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE run_steps ADD COLUMN command_text TEXT');
}
