import type { SqliteDatabase } from '../../../shared/db/Database';
import type { TaskStatus } from '../../tasks/TaskStatus';

/** A run's worktree as it is written down. */
export interface RunPlace {
  serverName: string | null;
  path: string | null;
  branch: string | null;
  status: TaskStatus;
}

export function runPlace(db: SqliteDatabase, runId: number): RunPlace {
  const place = db.prepare(
    'SELECT server_name AS serverName, worktree_path AS path, worktree_branch AS branch, status FROM runs WHERE id = ?',
  ).get(runId) as RunPlace | undefined;
  if (!place) throw new Error(`Run ${runId} is gone`);
  return place;
}
