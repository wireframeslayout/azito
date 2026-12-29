import type Database from 'better-sqlite3';

export const version = 105;
export const description = 'Thread archive: archived_at and archived_with_parent on tasks';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE tasks ADD COLUMN archived_at TEXT');
  db.exec('ALTER TABLE tasks ADD COLUMN archived_with_parent INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    UPDATE tasks
    SET archived_at = updated_at
    WHERE (
      SELECT status FROM runs
      WHERE runs.task_id = tasks.id
        AND runs.end_reason IS NOT 'withdrawn'
      ORDER BY runs.number DESC
      LIMIT 1
    ) = 'archived'
  `);
}
