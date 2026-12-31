import type { UnitPlaceView } from '@azito/contract';
import type { IServerRepository } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { IWindowRepository, Window } from '../windows/Window';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { ITaskRepository, Task } from './Task';
import { resolveTaskServerName } from './execution/TaskExecutionEnv';

export interface RemainingUnitPlacesDeps {
  taskRepo: Pick<ITaskRepository, 'findById' | 'stepsHold'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  transportFactory: Pick<TransportFactory, 'getFileOps'>;
  muxDriverRegistry: Pick<MuxDriverRegistry, 'resolve'>;
  windowRepo: Pick<IWindowRepository, 'findByTask'>;
  projectServerRepo: IProjectServerRepository;
}

/** Null: it is certainly gone. Otherwise whether the server could say that it is there. */
async function stillThere(look: () => Promise<boolean>): Promise<{ checked: boolean } | null> {
  try {
    return await look() ? { checked: true } : null;
  } catch (err) {
    console.warn(`[project-deletion] could not look: ${err instanceof Error ? err.message : String(err)}`);
    return { checked: false };
  }
}

async function windowPlace(deps: RemainingUnitPlacesDeps, threadId: number, window: Window): Promise<UnitPlaceView | null> {
  const place = { threadId, kind: 'window' as const, serverName: window.serverName, place: window.label || window.tmuxTarget };
  const server = deps.serverRepo.findByName(window.serverName);
  if (!server) return { ...place, checked: false };
  const found = await stillThere(async () => {
    const driver = deps.muxDriverRegistry.resolve(server);
    const ref = window.muxRef ?? await driver.resolveRef(server, window.tmuxTarget);
    return ref !== null && driver.windowExists(server, ref);
  });
  return found && { ...place, ...found };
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
  const found = await stillThere(async () => await deps.transportFactory.getFileOps(server).stat(path) !== null);
  return found && { ...place, ...found };
}

/** The worktree and windows a Unit made for the task that are there now: deleting its project leaves them. */
export async function remainingUnitPlaces(deps: RemainingUnitPlacesDeps, taskId: number): Promise<UnitPlaceView[]> {
  const task = deps.taskRepo.findById(taskId);
  if (!task) return [];
  const windows = deps.windowRepo.findByTask(taskId).filter((window) => !window.sleeping);
  const places = await Promise.all([worktreePlace(deps, task), ...windows.map((window) => windowPlace(deps, taskId, window))]);
  return places.filter((place) => place !== null);
}
