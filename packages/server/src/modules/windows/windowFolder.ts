import type { Window } from './Window';
import type { ITaskRepository } from '../tasks/Task';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { StartLocation, StartLocationPolicy } from '../sessions/StartLocationPolicy';

export interface WindowFolderDeps {
  taskRepo: Pick<ITaskRepository, 'findById'>;
  projectServerRepo: Pick<IProjectServerRepository, 'find'>;
  locations: Pick<StartLocationPolicy, 'resolve'>;
}

/** The project a window works in: its own, else its task's; null when it has neither. */
export function windowProjectId(deps: Pick<WindowFolderDeps, 'taskRepo'>, win: Window): number | null {
  if (win.projectId !== null || win.taskId === null) return win.projectId;
  return deps.taskRepo.findById(win.taskId)?.projectId ?? null;
}

/**
 * The folder a window works in, checked to be the project folder or inside one of its worktrees. The recorded working
 * folder only: the pane's current folder is not looked at. Whether a harness may run there (trust) is not asked here.
 */
export function locateWindowFolder(deps: WindowFolderDeps, win: Window, projectId: number): Promise<StartLocation> {
  const requested = win.workingDirectory || deps.projectServerRepo.find(projectId, win.serverName)?.workingDirectory || null;
  return deps.locations.resolve(projectId, win.serverName, requested);
}
