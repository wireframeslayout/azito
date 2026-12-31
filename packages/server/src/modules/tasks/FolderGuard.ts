import type { SqliteDatabase } from '../../shared/db/Database';
import { FileOpsError, type IFileOps } from '../../shared/fs/fileOps';
import { isHostPathContained } from '../../shared/os/hostPath';
import type { HostPlatform } from '../../shared/os/hostEnv';
import { keptFor, type KeptReason } from '../git/keptReason';

/** What a removal is part of: what goes away with it does not hold the folder. */
export interface Removal {
  /** The task whose folder it is. */
  taskId: number;
  /** Set when the whole project is being deleted. */
  deletingProjectId?: number;
}

interface FolderUser {
  path: string;
  /** Names it to the person, in no language: the project, and what of it. */
  what: string;
}

/**
 * Everything on a server that stays after the removal and works in a folder of its own: open conversations (a step's only
 * of another task), windows, the registered folders of projects, and the folders and run worktrees of other threads.
 */
const USERS = `
  SELECT s.cwd AS path, p.name || ' / W-' || s.number AS what FROM sessions s JOIN projects p ON p.id = s.project_id
    WHERE s.server_name = @server AND s.archived_at IS NULL AND s.project_id IS NOT @project AND (s.for_step = 0 OR s.task_id IS NOT @task)
  UNION ALL
  SELECT w.working_directory, COALESCE(p.name, '-') || ' / ' || w.label FROM windows w
    LEFT JOIN tasks t ON t.id = w.task_id LEFT JOIN projects p ON p.id = COALESCE(w.project_id, t.project_id)
    WHERE w.server_name = @server AND w.working_directory IS NOT NULL AND w.task_id IS NOT @task AND (@project IS NULL OR p.id IS NOT @project)
  UNION ALL
  SELECT ps.working_directory, p.name FROM project_servers ps JOIN projects p ON p.id = ps.project_id
    WHERE ps.server_name = @server AND ps.working_directory IS NOT NULL AND ps.project_id IS NOT @project
  UNION ALL
  SELECT t.working_directory, COALESCE(p.name, '-') || ' / #' || t.id FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
    WHERE (t.server_name = @server OR t.server_name IS NULL) AND t.working_directory IS NOT NULL AND t.archived_at IS NULL
      AND t.id IS NOT @task AND (@project IS NULL OR t.project_id IS NOT @project)
  UNION ALL
  SELECT r.worktree_path, COALESCE(p.name, '-') || ' / #' || t.id FROM runs r JOIN tasks t ON t.id = r.task_id
    LEFT JOIN projects p ON p.id = t.project_id
    WHERE r.server_name = @server AND r.worktree_path IS NOT NULL AND t.archived_at IS NULL
      AND t.id IS NOT @task AND (@project IS NULL OR t.project_id IS NOT @project)
`;

/** The one judgement of whether a task's folder may be removed while others could be working in it. */
export class FolderGuard {
  /** The folders being removed, by their real paths. */
  private readonly removing = new Set<{ serverName: string; platform: HostPlatform; path: string }>();

  constructor(private readonly db: SqliteDatabase) {}

  /** Whether `folder` (a real path on the server) is in one that is being removed: nothing is to begin there. */
  isBeingRemoved(serverName: string, folder: string): boolean {
    return [...this.removing].some((claim) => claim.serverName === serverName
      && isHostPathContained(claim.platform, { target: folder, allowedRoot: claim.path }));
  }

  /**
   * Runs `remove` only while nothing that stays works in the folder or below it, compared by real paths; nothing begins
   * there meanwhile. What holds it is answered instead. Rejects when that cannot be told.
   */
  async whileUnused(
    serverName: string, files: Pick<IFileOps, 'platform' | 'realpath'>, folder: string, { taskId, deletingProjectId }: Removal,
    remove: () => Promise<KeptReason | null>,
  ): Promise<KeptReason | null> {
    const target = await realpathIfThere(files, folder);
    if (target === null) return remove();
    const claim = { serverName, platform: files.platform, path: target };
    // Before the users are read: one written down after that finds the claim.
    this.removing.add(claim);
    try {
      const users = this.db.prepare(USERS).all({ server: serverName, task: taskId, project: deletingProjectId ?? null }) as FolderUser[];
      for (const user of users) {
        const real = await realpathIfThere(files, user.path);
        if (real !== null && isHostPathContained(files.platform, { target: real, allowedRoot: target })) {
          return keptFor('in_use_elsewhere', `it is used by ${user.what}`, user.what);
        }
      }
      return await remove();
    } finally {
      this.removing.delete(claim);
    }
  }
}

/** The real path, or null when there is nothing there. */
async function realpathIfThere(files: Pick<IFileOps, 'realpath'>, folder: string): Promise<string | null> {
  try {
    return await files.realpath(folder);
  } catch (err) {
    if (err instanceof FileOpsError && err.code === 'NOT_FOUND') return null;
    throw err;
  }
}
