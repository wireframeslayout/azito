import type { UnitPlaceView } from '@azito/contract';
import type { IServerRepository } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { IWindowRepository, Window } from '../windows/Window';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { ITaskRepository, Task } from './Task';
import { windowPresence } from './windowPresence';
import { resolveTaskServerName } from './execution/TaskExecutionEnv';

export interface RemainingUnitPlacesDeps {
  taskRepo: Pick<ITaskRepository, 'findById' | 'stepsHold'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  transportFactory: Pick<TransportFactory, 'getFileOps'>;
  muxDriverRegistry: Pick<MuxDriverRegistry, 'resolve'>;
  windowRepo: Pick<IWindowRepository, 'findByTask'>;
  projectServerRepo: IProjectServerRepository;
}

async function windowPlace(deps: RemainingUnitPlacesDeps, threadId: number, window: Window): Promise<UnitPlaceView | null> {
  const presence = await windowPresence(deps, window);
  if (presence === 'gone') return null;
  return { threadId, kind: 'window', serverName: window.serverName, place: window.label || window.tmuxTarget, checked: presence === 'there' };
}

async function worktreePlace(deps: RemainingUnitPlacesDeps, task: Task): Promise<UnitPlaceView | null> {
  const path = task.worktreePath;
  // A workflow run's worktree is judged by the deletion itself.
  if (!path || deps.taskRepo.stepsHold(task.id)?.worktree) return null;
  const serverName = resolveTaskServerName(task, deps.projectServerRepo);
  if (!serverName) return null;
  const place = { threadId: task.id, kind: 'worktree' as const, serverName, place: path };
  const server = deps.serverRepo.findByName(serverName);
  if (!server) return { ...place, checked: false };
  try {
    return await deps.transportFactory.getFileOps(server).stat(path) === null ? null : { ...place, checked: true };
  } catch (err) {
    console.warn(`[project-deletion] could not look for ${path}: ${err instanceof Error ? err.message : String(err)}`);
    return { ...place, checked: false };
  }
}

/** The worktree and windows a Unit made for the task that are there now: deleting its project leaves them. */
export async function remainingUnitPlaces(deps: RemainingUnitPlacesDeps, taskId: number): Promise<UnitPlaceView[]> {
  const task = deps.taskRepo.findById(taskId);
  if (!task) return [];
  const windows = deps.windowRepo.findByTask(taskId);
  const places = await Promise.all([worktreePlace(deps, task), ...windows.map((window) => windowPlace(deps, taskId, window))]);
  return places.filter((place) => place !== null);
}
