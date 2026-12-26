import type { IProjectServerRepository, ProjectServer } from '../../projects/ProjectServer';
import type { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import type { Unit } from '../../units/Unit';
import type { Task } from '../Task';

/**
 * What one launch was resolved to, before the lock. The check of what is launched, the run's snapshot, the worktree, the
 * worker and the first instruction are all made from these: a setting changed meanwhile is not mixed in, and an approval
 * given to the changed one does not start this.
 */
export interface LaunchValues {
  readonly task: Task;
  readonly unit: Unit;
  /** Each package read once. */
  readonly sidekicks: SidekickPackageLoader;
  readonly serverName: string;
  /** Whether the project was linked to that server when the launch read it: the link holds the directory. */
  readonly linked: boolean;
  /** The project's configured directory on that server: the boundary, and where to work when the task names none. */
  readonly allowedRoot: string | null;
  /** Where the work is done, resolved and checked to be inside the boundary. */
  readonly workingDir: string | null;
}

/** A value of the launch cannot be told any more: nothing is started, and why is said. */
export class LaunchValuesGoneError extends Error {}

/**
 * Called in the lock, before the gate. A link that is gone takes the working directory out of what is checked and approved,
 * while the launch would still go to the directory read before: missing is not the same as unchanged.
 */
export function assertLaunchValuesHold(repo: IProjectServerRepository, launch: LaunchValues): void {
  if (launch.linked && !repo.find(launch.task.projectId, launch.serverName)) {
    throw new LaunchValuesGoneError(`プロジェクトとサーバー「${launch.serverName}」の結び付きが起動を待つ間に削除されたため、起動を中断しました`);
  }
}

/** The project servers as this launch read them: the row is read again, its working directory is the launch's. */
export function launchProjectServers(repo: IProjectServerRepository, launch: LaunchValues): IProjectServerRepository {
  const pinned = (row: ProjectServer): ProjectServer => (row.serverName === launch.serverName ? { ...row, workingDirectory: launch.allowedRoot } : row);
  return {
    find: (projectId: number, serverName: string) => {
      const row = repo.find(projectId, serverName);
      return row ? { ...row, workingDirectory: serverName === launch.serverName ? launch.allowedRoot : row.workingDirectory } : row;
    },
    findByProject: (projectId: number) => repo.findByProject(projectId).map(pinned),
  } as unknown as IProjectServerRepository;
}
