import type { SqliteDatabase } from '../../../shared/db/Database';
import { NOT_WITHDRAWN } from '../../../shared/db/currentRun';

export interface ConversationPlaceRow {
  threadId: number;
  projectId: number;
  serverName: string;
  path: string;
  activeAt: string;
}

export interface RunPlaceRow extends ConversationPlaceRow {
  branch: string | null;
  baseBranch: string | null;
  changedFiles: string | null;
}

/** Where a thread and its subthreads have worked: the worktrees of their runs and the folders of their conversations. */
export class SqliteThreadPlaceRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** Every started run with a worktree, oldest first. */
  runs(threadId: number): RunPlaceRow[] {
    return this.db.prepare(`
      SELECT r.task_id AS threadId, t.project_id AS projectId, r.server_name AS serverName, r.worktree_path AS path,
        r.worktree_branch AS branch, r.base_branch AS baseBranch, r.changed_files AS changedFiles,
        COALESCE(r.ended_at, r.started_at) AS activeAt
      FROM runs r JOIN tasks t ON t.id = r.task_id
      WHERE (t.id = ? OR t.parent_id = ?) AND t.project_id IS NOT NULL AND r.started_at IS NOT NULL AND ${NOT_WITHDRAWN}
        AND r.worktree_path IS NOT NULL AND r.server_name IS NOT NULL
      ORDER BY r.id
    `).all(threadId, threadId) as RunPlaceRow[];
  }

  /** Step conversations work in their run's worktree and are not listed here. */
  conversations(threadId: number): ConversationPlaceRow[] {
    return this.db.prepare(`
      SELECT s.task_id AS threadId, s.project_id AS projectId, s.server_name AS serverName, s.cwd AS path, s.updated_at AS activeAt
      FROM sessions s JOIN tasks t ON t.id = s.task_id
      WHERE (t.id = ? OR t.parent_id = ?) AND s.for_step = 0
      ORDER BY s.id
    `).all(threadId, threadId) as ConversationPlaceRow[];
  }
}
