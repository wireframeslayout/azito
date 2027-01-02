import type Database from 'better-sqlite3';

export const version = 144;
export const description = 'automation_fires.worktree_*: where the clearing of a finished fire\'s worktree stands; runs.worktree_base_commit / worktree_made_branch: what a run\'s worktree was made from';

export function up(db: Database.Database): void {
  // NULL for every fire that ended before this: nothing of them is cleared.
  db.exec(`ALTER TABLE automation_fires ADD COLUMN worktree_cleanup TEXT
    CHECK (worktree_cleanup IN ('pending', 'removing', 'removed', 'kept'))`);
  db.exec('ALTER TABLE automation_fires ADD COLUMN worktree_code TEXT');
  db.exec('ALTER TABLE automation_fires ADD COLUMN worktree_detail TEXT');
  db.exec('ALTER TABLE automation_fires ADD COLUMN worktree_path TEXT');
  db.exec('ALTER TABLE automation_fires ADD COLUMN worktree_branch TEXT');
  db.exec('ALTER TABLE automation_fires ADD COLUMN worktree_since TEXT');
  db.exec('ALTER TABLE runs ADD COLUMN worktree_base_commit TEXT');
  db.exec('ALTER TABLE runs ADD COLUMN worktree_made_branch INTEGER');
}
