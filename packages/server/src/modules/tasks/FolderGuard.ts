import { realpathSync } from 'fs';
import type { SqliteDatabase } from '../../shared/db/Database';
import { FolderBeingRemovedError } from '../../shared/folderBeingRemoved';
import { LocalFileOps } from '../../shared/fs/LocalFileOps';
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
  /** A window the caller is about to close. */
  closingWindowId?: number;
}

interface FolderUser {
  path: string;
  /** Names it to the person, in no language: the project, and what of it. */
  what: string;
  /** Set for a window. */
  windowId: number | null;
  /** 1 for a window of the task whose folder it is. */
  own: number;
  /**
   * 1 for a window of what is being removed: unlike a record that goes with the deletion, the window itself stays on its
   * server unless it is closed.
   */
  leaving: number;
}

interface Claim {
  serverName: string;
  platform: HostPlatform;
  /** The real path, and the one it was asked by. */
  paths: string[];
  /** Whether the folder is on this machine, where another spelling can be resolved at once. */
  local: boolean;
}

/**
 * Everything on a server that stays after the removal and works in a folder of its own: open conversations (a step's only
 * of another task), windows, the registered folders of projects, and the folders and run worktrees of other threads.
 */
const USERS = `
  SELECT s.cwd AS path, p.name || ' / W-' || s.number AS what, NULL AS windowId, 0 AS own, 0 AS leaving FROM sessions s JOIN projects p ON p.id = s.project_id
    WHERE s.server_name = @server AND s.archived_at IS NULL AND s.project_id IS NOT @project AND (s.for_step = 0 OR s.task_id IS NOT @task)
  UNION ALL
  SELECT w.working_directory, COALESCE(p.name, '-') || ' / ' || w.label, w.id, w.task_id IS @task,
      w.task_id IS @task OR (@project IS NOT NULL AND p.id IS @project) FROM windows w
    LEFT JOIN tasks t ON t.id = w.task_id LEFT JOIN projects p ON p.id = COALESCE(w.project_id, t.project_id)
    WHERE w.server_name = @server AND w.working_directory IS NOT NULL AND w.id IS NOT @closing
  UNION ALL
  SELECT ps.working_directory, p.name, NULL, 0, 0 FROM project_servers ps JOIN projects p ON p.id = ps.project_id
    WHERE ps.server_name = @server AND ps.working_directory IS NOT NULL AND ps.project_id IS NOT @project
  UNION ALL
  SELECT t.working_directory, COALESCE(p.name, '-') || ' / #' || t.id, NULL, 0, 0 FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
    WHERE (t.server_name = @server OR t.server_name IS NULL) AND t.working_directory IS NOT NULL AND t.archived_at IS NULL
      AND t.id IS NOT @task AND (@project IS NULL OR t.project_id IS NOT @project)
  UNION ALL
  SELECT r.worktree_path, COALESCE(p.name, '-') || ' / #' || t.id, NULL, 0, 0 FROM runs r JOIN tasks t ON t.id = r.task_id
    LEFT JOIN projects p ON p.id = t.project_id
    WHERE r.server_name = @server AND r.worktree_path IS NOT NULL AND t.archived_at IS NULL
      AND t.id IS NOT @task AND (@project IS NULL OR t.project_id IS NOT @project)
`;

/** The one judgement of whether a task's folder may be removed while others could be working in it. */
export class FolderGuard {
  /** The folders being removed. */
  private readonly removing = new Set<Claim>();
  /** The saved folders of the windows being brought back: no row says yet that they are worked in. */
  private readonly resumed = new Set<{ serverName: string; path: string }>();

  /** `isWindowGone`: true only for a window certainly not on its server any more. */
  constructor(private readonly db: SqliteDatabase, private readonly isWindowGone: (windowId: number) => Promise<boolean>) {}

  /** Whether `folder` on the server is in one that is being removed. */
  isBeingRemoved(serverName: string, folder: string): boolean {
    return [...this.removing].some((claim) => claim.serverName === serverName
      && [folder, ...(claim.local ? resolvedNow(folder) : [])].some((spelling) =>
        claim.paths.some((root) => isHostPathContained(claim.platform, { target: spelling, allowedRoot: root }))));
  }

  /** Asked, with nothing awaited after it, before something is written down or begun in `folder`. */
  assertStays(serverName: string, folder: string): void {
    if (this.isBeingRemoved(serverName, folder)) throw new FolderBeingRemovedError(folder);
  }

  /**
   * The one way a window is brought back (a respawn, a wake, a restore): refused when one of its saved folders is being
   * removed, and each of them is kept from removal while `run` lasts — the window is not on its server until then.
   */
  async resuming<T>(serverName: string, folders: ReadonlyArray<string | null | undefined>, run: () => Promise<T>): Promise<T> {
    const saved = folders.filter((folder): folder is string => !!folder);
    for (const folder of saved) this.assertStays(serverName, folder);
    const held = saved.map((path) => ({ serverName, path }));
    for (const one of held) this.resumed.add(one);
    try {
      return await run();
    } finally {
      for (const one of held) this.resumed.delete(one);
    }
  }

  /** What keeps the folder from being removed, or null. Reads only. */
  async holderOf(serverName: string, files: Pick<IFileOps, 'platform' | 'realpath'>, folder: string, removal: Removal): Promise<KeptReason | null> {
    const target = await realpathIfThere(files, folder);
    return target === null ? null : this.userWithin(serverName, files, target, removal);
  }

  /**
   * Runs `remove` only while nothing that stays works in the folder or below it, compared by real paths; nothing begins
   * there meanwhile. What holds it is answered instead. Rejects when that cannot be told.
   */
  async whileUnused(
    serverName: string, files: IFileOps | Pick<IFileOps, 'platform' | 'realpath'>, folder: string, removal: Removal,
    remove: () => Promise<KeptReason | null>,
  ): Promise<KeptReason | null> {
    const target = await realpathIfThere(files, folder);
    if (target === null) return remove();
    const claim: Claim = { serverName, platform: files.platform, paths: [target, folder], local: files instanceof LocalFileOps };
    // Before the users are read: one written down after that finds the claim.
    this.removing.add(claim);
    try {
      return await this.userWithin(serverName, files, target, removal) ?? await remove();
    } finally {
      this.removing.delete(claim);
    }
  }

  private async userWithin(
    serverName: string, files: Pick<IFileOps, 'platform' | 'realpath'>, target: string, { taskId, deletingProjectId, closingWindowId }: Removal,
  ): Promise<KeptReason | null> {
    const users = this.db.prepare(USERS)
      .all({ server: serverName, task: taskId, project: deletingProjectId ?? null, closing: closingWindowId ?? null }) as FolderUser[];
    for (const { serverName: at, path } of this.resumed) {
      if (at === serverName) users.push({ path, what: 'a window being resumed', windowId: null, own: 0, leaving: 0 });
    }
    // A window of the task itself is answered only when nothing else holds the folder: closing it would not be enough.
    let ownWindow: KeptReason | null = null;
    for (const user of users) {
      // One that cannot be resolved is compared as it is written: a folder of no concern must not keep every other one.
      const real = await realpathIfThere(files, user.path).catch((err: unknown) => {
        console.warn(`[folders] ${user.path} of ${user.what} could not be resolved: ${err instanceof Error ? err.message : String(err)}`);
        return user.path;
      });
      if (real === null || !isHostPathContained(files.platform, { target: real, allowedRoot: target })) continue;
      if (user.leaving === 1 && await this.isWindowGone(user.windowId!)) continue;
      if (user.own === 1 && deletingProjectId === undefined) {
        const label = user.what.slice(user.what.indexOf(' / ') + 3);
        ownWindow ??= { ...keptFor('own_window_open', `the task's own window ${label} is open`, label), window: { serverName, windowId: user.windowId! } };
        continue;
      }
      return keptFor('in_use_elsewhere', `it is used by ${user.what}`, user.what);
    }
    return ownWindow;
  }
}

/** The real path of a folder of this machine, when there is one to be had. */
function resolvedNow(folder: string): string[] {
  try {
    return [realpathSync.native(folder)];
  } catch {
    // Nothing there, or not readable: it is compared as it is written.
    return [];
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
