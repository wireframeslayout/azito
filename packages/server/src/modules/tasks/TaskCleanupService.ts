import { readdirSync, unlinkSync } from 'fs';
import { KeyedMutex } from '../../shared/keyedMutex';
import { taskResourceName } from '../../shared/resourceNames';
import * as path from 'path';
import type { StepsHold } from '../runs/Run';
import type { ITaskRepository, Task } from './Task';
import type { IExecutionLogRepository } from './ExecutionLog';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { recordedTempFilePaths, recordedTempFilePathsOnHost } from './recordedTempFiles';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { keptFor, type KeptReason } from '../git/keptReason';
import { lookForFolder } from '../git/waitUntilFree';
import type { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { IProjectRepository } from '../projects/Project';
import type { FolderGuard, Removal } from './FolderGuard';
import { resolveTaskServerName, resolveMuxWorkspace } from './execution/TaskExecutionEnv';
import { isPrimaryTaskWindow, type IWindowRepository } from '../windows/Window';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import { resolveKillOutcome } from '../tmux/killOutcome';
import { muxWindowTarget } from '../tmux/muxWindowTarget';
import { taskWindowRef } from '../tmux/windowIdentity';
import { resolveStoredWindowKind } from '../tmux/storedWindowKind';
import { taskIdOfWorktreePath } from '../git/gitPath';
import { platformOfProfile } from '../../shared/os/hostProfile';
import { hostPathFor } from '@azito/shared';
import { FileOpsError, type IFileOps } from '../../shared/fs/fileOps';
import { pathApiFor } from '../../shared/os/hostPath';
import type { IServerTransport } from '../servers/transport/ServerTransport';
import type { HostPlatform } from '../../shared/os/hostEnv';

/**
 * Whether `worktreePath` may be removed as the task's own worktree: it resolves, on the host, to the folder of its recorded
 * name (the caller has checked that the name is this task's) under `.worktrees` of the repository's resolved directory. A path that is already gone (`NOT_FOUND`) cannot be compared and is let through: removing
 * it only prunes git's registry, and nothing is deleted on the strength of how the path is spelled.
 */
async function mayRemoveWorktree(transport: IServerTransport, platform: HostPlatform, repoDir: string, worktreePath: string): Promise<boolean> {
  const api = hostPathFor(platform);
  const files = transport.files();
  try {
    const actual = await files.realpath(worktreePath);
    const expected = api.join(await files.realpath(repoDir), '.worktrees', api.basename(api.normalize(worktreePath)));
    return api.samePath(actual, expected);
  } catch (err) {
    if (err instanceof FileOpsError && err.code === 'NOT_FOUND') return true;
    throw err;
  }
}

/**
 * Removes the task's temp files of the hub's own server: the paths recorded in its execution_log first, then whatever
 * carries the task's file-name prefixes in the folders the hub places them in (the current one, plus the legacy `/tmp`
 * on Unix — see TaskTempFiles.hubScanDirs).
 */
function removeTempFiles(taskId: number, taskTempFiles: TaskTempFiles, recorded: readonly string[], log: { warn: (msg: string) => void }): void {
  const remove = (filePath: string): void => {
    try { unlinkSync(filePath); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      log.warn(`[task-cleanup] Failed to remove temp file ${filePath}: ${(e as Error).message}`);
    }
  };
  recorded.forEach(remove);
  // The older form carries the number only, which an older version also issues: it is swept only for a task that recorded one.
  const legacy = TaskTempFiles.legacyPrefixesForTask(taskId);
  const hasLegacy = recorded.some((file) => legacy.some((prefix) => path.basename(file).startsWith(prefix)));
  const prefixes = [...TaskTempFiles.prefixesForTask(taskId), ...(hasLegacy ? legacy : [])];
  for (const dir of taskTempFiles.hubScanDirs()) {
    try {
      for (const f of readdirSync(dir)) {
        if (prefixes.some(p => f.startsWith(p))) remove(path.join(dir, f));
      }
    } catch (e) {
      log.warn(`[task-cleanup] Failed to read ${dir} for cleanup: ${(e as Error).message}`);
    }
  }
}

/** What became of the removal of a run's worktree. */
export type StepsRemoval = 'removed' | 'absent' | KeptWorktree;

const keptOf = (removal: StepsRemoval): KeptWorktree | null => (typeof removal === 'string' ? null : removal);

/** The real path of an existing entry, or null when there is none. */
async function realpathIfExists(files: IFileOps, filePath: string): Promise<string | null> {
  try {
    return await files.realpath(filePath);
  } catch (e) {
    if (e instanceof FileOpsError && e.code === 'NOT_FOUND') return null;
    throw e;
  }
}

/** A workflow run's worktree about to be removed. */
export interface StepsPlace {
  path: string;
  branch: string;
  /** The repository it is a worktree of. */
  repoDir: string;
  transport: IServerTransport;
}

/** More that a removal by itself asks, and does, while the folder is held. */
export interface DueRemoval {
  /** Asked right before it is removed: why it stays, or null. */
  keeps(place: StepsPlace): Promise<KeptReason | null>;
  /** It is gone. */
  removed(place: StepsPlace): Promise<void>;
}

/** A workflow run's worktree a cleanup left where it is, and why. */
export interface KeptWorktree extends KeptReason {
  path: string;
  /** Its place cannot be looked at (the server is not registered): a person may delete the task without it. */
  unverifiable: boolean;
}

export interface TaskCleanupDeps {
  taskRepo: Pick<ITaskRepository, 'stepsHold'>;
  serverRepo: IServerRepository;
  worktreeServiceFactory: WorktreeServiceFactory;
  transportFactory: TransportFactory;
  projectServerRepo: IProjectServerRepository;
  projectRepo: IProjectRepository;
  muxDriverRegistry: MuxDriverRegistry;
  windowRepo: IWindowRepository;
  logRepo: IExecutionLogRepository;
  taskTempFiles: TaskTempFiles;
  /** What else works in a worktree about to be removed. */
  folders: Pick<FolderGuard, 'whileUnused' | 'holderOf'>;
}

export class TaskCleanupService {
  /** One removal of a task's run worktree at a time: a deletion and a clearing by itself may meet. */
  private readonly removals = new KeyedMutex();

  constructor(private deps: TaskCleanupDeps) {}

  /**
   * First step of deleting / archiving a task, before anything is changed (approval consumption, stopping
   * the execution, closing the window, deleting rows): throws MuxDriverUnavailableError (503) when the mux
   * driver of the task's window is not usable, so the request can be refused with nothing changed — deleting
   * the task and its window rows would otherwise orphan a misao window with no identity left to remove it by.
   */
  assertWindowCloseable(task: Task): void {
    const { serverRepo, projectServerRepo } = this.deps;
    const serverName = resolveTaskServerName(task, projectServerRepo);
    const server = serverName ? serverRepo.findByName(serverName) : null;
    if (!task.tmuxWindow || !server) return;
    this.deps.muxDriverRegistry.resolve(server);
  }

  /**
   * Closes the task's window by its identity — the primary window row's mux_ref for misao, otherwise
   * task.tmuxWindow. Run after the approval was handled and the execution stopped, so nothing keeps using the
   * window while it closes, and an approval conflict (409) leaves the window alone.
   * A window that could not be confirmed closed is a warning; the caller carries on.
   * A connection that drops DURING the close throws MuxDriverUnavailableError (503) with the execution already
   * stopped and the task and its rows kept — accepted: the request can simply be retried. A connection loss the
   * driver reports only as a failed result (not as an error) cannot be told apart from another failure and is
   * a warning.
   */
  async closeWindow(task: Task, log: { warn: (msg: string) => void }): Promise<void> {
    const { serverRepo, projectServerRepo, windowRepo } = this.deps;
    const serverName = resolveTaskServerName(task, projectServerRepo);
    const server = serverName ? serverRepo.findByName(serverName) : null;
    if (!task.tmuxWindow || !serverName || !server) return;

    const driver = this.deps.muxDriverRegistry.resolve(server);
    const muxWorkspace = resolveMuxWorkspace(task.projectId, serverName, projectServerRepo);
    const primaryWin = windowRepo.findByTask(task.id).find((w) => isPrimaryTaskWindow(w));
    const ref = taskWindowRef(task, primaryWin, muxWorkspace, await resolveStoredWindowKind(this.deps.muxDriverRegistry, server, primaryWin, muxWorkspace, task.tmuxWindow));
    if (!ref) return;
    const closing = driver.closeWindow(server, ref);
    try {
      await closing;
    } catch (err) {
      if (err instanceof MuxDriverUnavailableError) throw err;
    }
    const outcome = await resolveKillOutcome(closing);
    if (!outcome.success) {
      log.warn(`[task-cleanup] Failed to close window ${muxWindowTarget(ref)} of task ${task.id}: ${outcome.result.stderr || outcome.result.stdout}`);
    }
  }

  /**
   * The task's temp files on another host (an agent's): the paths recorded in its execution_log, removed through that host's own file
   * operations. The prompt file (#532) holds the task's text and is not left behind there. A recorded path is trusted only as far as
   * the hub wrote it: it has to be a file directly in the temp folder the agent reported (its real path, so a link in the parent is no
   * way out of it) and carry this task's file name, and it is removed with `unlink`, which refuses a directory and is never recursive.
   * A file that is already gone is fine.
   */
  private async removeHostTempFiles(task: Task, server: ServerConfig, log: { warn: (msg: string) => void }): Promise<void> {
    const files = this.deps.transportFactory.getTransport(server).files();
    const recorded = recordedTempFilePathsOnHost(this.deps.logRepo.findByTask(task.id), task.id, files.platform);
    if (recorded.length === 0) return;
    // Asking the agent for its temp folder needs the agent: one that is offline must not stop the task from being deleted or archived,
    // as the worktree's removal above does not. The files are left (and said so) in that case.
    let tempServer: Awaited<ReturnType<TransportFactory['taskTempServer']>>;
    let tempDir: string | null;
    try {
      tempServer = await this.deps.transportFactory.taskTempServer(server);
      if (tempServer.type !== 'agent') return;
      tempDir = await realpathIfExists(files, tempServer.tmpDir);
    } catch (e) {
      log.warn(`[task-cleanup] Not removing the temp files of task ${task.id} on ${server.name}: the temp folder could not be read (${(e as Error).message})`);
      return;
    }
    if (tempDir === null) return;
    const pathApi = pathApiFor(files.platform);
    const sameDirectory = (a: string, b: string): boolean => (files.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    const namePattern = new RegExp(`^azito-(?:prompt|pipe|output|rules)-(?:g\\d+-)?${task.id}-[A-Za-z0-9._-]+$`);
    for (const filePath of recorded) {
      try {
        const parent = await realpathIfExists(files, pathApi.dirname(filePath));
        if (!namePattern.test(pathApi.basename(filePath)) || parent === null || !sameDirectory(parent, tempDir)) {
          log.warn(`[task-cleanup] Not removing ${filePath} on ${server.name}: not a file of task ${task.id} directly in ${tempServer.tmpDir}`);
          continue;
        }
        await files.unlink(filePath);
      } catch (e) {
        if (e instanceof FileOpsError && e.code === 'NOT_FOUND') continue;
        log.warn(`[task-cleanup] Failed to remove temp file ${filePath} on ${server.name}: ${(e as Error).message}`);
      }
    }
  }

  /**
   * Who else works in the task's worktree, asked before anything of the task is stopped; null when no one is seen there.
   * What cannot be looked at now is judged again at the removal.
   */
  async worktreeHeldByOthers(task: Task): Promise<KeptWorktree | null> {
    const { serverRepo, projectServerRepo, transportFactory, taskRepo, windowRepo, folders } = this.deps;
    const made = taskRepo.stepsHold(task.id)?.worktree;
    const worktreePath = made?.path ?? (task.worktreeBranch === null ? null : task.worktreePath);
    const serverName = made?.serverName ?? resolveTaskServerName(task, projectServerRepo);
    const server = serverName ? serverRepo.findByName(serverName) : null;
    if (!worktreePath || !server) return null;
    const closing = windowRepo.findByTask(task.id).find((w) => isPrimaryTaskWindow(w));
    try {
      const files = transportFactory.getTransport(server).files();
      // By the host's own path rules, as the removal judges it: otherwise it would be refused only after the task was stopped.
      if (taskIdOfWorktreePath(files.platform, worktreePath) !== task.id) return null;
      const held = await folders.holderOf(server.name, files, worktreePath, { taskId: task.id, closingWindowId: closing?.id });
      return held && { path: worktreePath, ...held, unverifiable: false };
    } catch (err) {
      console.warn(`[task-cleanup] Who uses ${worktreePath} could not be looked at: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** `left`: a Unit's worktree that stays although the task goes, which the answer says. */
  async cleanup(task: Task, log: { warn: (msg: string) => void }): Promise<{ kept: KeptWorktree | null; left: KeptWorktree | null }> {
    const { serverRepo, worktreeServiceFactory, transportFactory, projectServerRepo, projectRepo } = this.deps;

    const resolvedServerName = resolveTaskServerName(task, projectServerRepo);
    const server = resolvedServerName ? serverRepo.findByName(resolvedServerName) : null;

    // A workflow run's worktree is judged by what it holds, not by the path the current run happens to carry.
    const made = this.deps.taskRepo.stepsHold(task.id)?.worktree ?? null;
    let kept = made ? keptOf(await this.removeStepsWorktree({ taskId: task.id }, made)) : null;
    if (kept) log.warn(`[task-cleanup] Keeping the worktree ${kept.path} of task ${task.id}: ${kept.reason}`);

    let left: KeptWorktree | null = null;
    if (!server || !resolvedServerName) return { kept, left };

    if (!made && task.worktreePath) {
      const platform = platformOfProfile(transportFactory.hostProfileFor(server));
      if (taskIdOfWorktreePath(platform, task.worktreePath) !== task.id) {
        log.warn(`[task-cleanup] Skipping worktree removal: not the worktree path of task ${task.id} (<repo>/.worktrees/${taskResourceName(task.id)}): ${task.worktreePath}`);
        left = await this.leftAt(server, task.worktreePath, keptFor('unconfirmed', 'it is not the worktree path of this task'));
      } else if (task.worktreeBranch === null) {
        // Written down before it was made: what is there may be someone else's.
        log.warn(`[task-cleanup] Skipping worktree removal: ${task.worktreePath} was never confirmed as made`);
        left = await this.leftAt(server, task.worktreePath, keptFor('unconfirmed', 'it was never confirmed as this task\'s worktree'));
      } else {
        const project = projectRepo.findById(task.projectId);
        const projectServer = project
          ? projectServerRepo.find(task.projectId, resolvedServerName)
          : null;
        const repoDir = task.workingDirectory || projectServer?.workingDirectory;
        if (repoDir) {
          try {
            const transport = transportFactory.getTransport(server);
            if (!(await mayRemoveWorktree(transport, platform, repoDir, task.worktreePath))) {
              log.warn(`[task-cleanup] Skipping worktree removal: ${task.worktreePath} is not under ${repoDir}/.worktrees`);
              left = await this.leftAt(server, task.worktreePath, keptFor('unconfirmed', `it is not under ${repoDir}/.worktrees`));
            } else {
              const worktreePath = task.worktreePath;
              const held = await this.deps.folders.whileUnused(server.name, transport.files(), worktreePath, { taskId: task.id }, async () => {
                await worktreeServiceFactory.create(transport).remove(repoDir, worktreePath);
                return null;
              });
              if (held) {
                log.warn(`[task-cleanup] Keeping the worktree ${worktreePath} of task ${task.id}: ${held.reason}`);
                kept = { path: worktreePath, ...held, unverifiable: false };
              }
            }
          } catch (e) {
            const { message } = e as Error;
            log.warn(`[task-cleanup] Failed to remove worktree ${task.worktreePath}: ${message}`);
            left = await this.leftAt(server, task.worktreePath, keptFor('check_failed', message, message));
          }
        }
      }
    }

    if (server.type === 'local') {
      removeTempFiles(task.id, this.deps.taskTempFiles, recordedTempFilePaths(this.deps.logRepo.findByTask(task.id), task.id), log);
    } else {
      await this.removeHostTempFiles(task, server, log);
    }
    return { kept, left };
  }

  /** The worktree to report as left, unless there is certainly nothing there. */
  private async leftAt(server: ServerConfig, worktreePath: string, why: KeptReason): Promise<KeptWorktree | null> {
    const there = { path: worktreePath, ...why, unverifiable: false };
    try {
      return await this.deps.transportFactory.getTransport(server).files().stat(worktreePath) === null ? null : there;
    } catch {
      // Not seen to be gone: said.
      return there;
    }
  }

  /**
   * Removes a workflow run's worktree of the task, only when nothing in it would be lost; its branch stays. Null when it is
   * gone, or there is none.
   */
  async removeStepsWorktreeOf(removal: Removal): Promise<KeptWorktree | null> {
    const made = this.deps.taskRepo.stepsHold(removal.taskId)?.worktree;
    return made ? keptOf(await this.removeStepsWorktree(removal, made)) : null;
  }

  /**
   * As `removeStepsWorktreeOf`, for a removal nobody asked for, which `due` holds to more. `absent`: there was nothing to
   * remove.
   */
  async removeStepsWorktreeWhenDue(removal: Removal, due: DueRemoval): Promise<StepsRemoval> {
    const made = this.deps.taskRepo.stepsHold(removal.taskId)?.worktree;
    return made ? this.removeStepsWorktree(removal, made, due) : 'absent';
  }

  private removeStepsWorktree(removal: Removal, made: NonNullable<StepsHold['worktree']>, due?: DueRemoval): Promise<StepsRemoval> {
    return this.removals.withLock(String(removal.taskId), () => this.removeStepsWorktreeHeld(removal, made, due));
  }

  private async removeStepsWorktreeHeld(
    removal: Removal, { path: worktreePath, branch, plannedBranch, serverName }: NonNullable<StepsHold['worktree']>, due: DueRemoval | undefined,
  ): Promise<StepsRemoval> {
    const keep = (why: KeptReason, unverifiable = false): KeptWorktree => ({ path: worktreePath, ...why, unverifiable });
    const server = this.deps.serverRepo.findByName(serverName);
    if (!server) return keep(keptFor('server_missing', `its place cannot be checked: server ${serverName} is not registered`, serverName), true);
    try {
      const transport = this.deps.transportFactory.getTransport(server);
      // Not taken for gone while it lies under the name of a check that was cut off.
      const found = await lookForFolder(transport.files(), worktreePath);
      if (found.state === 'aside') return keep(keptFor('moved_aside', `it was left at ${found.aside} and could not be renamed back`, found.aside));
      if (found.state === 'gone') return 'absent';
      // The host's own path rules: the ones its file operations follow.
      const { platform } = transport.files();
      const api = hostPathFor(platform);
      const worktrees = api.dirname(worktreePath);
      const unconfirmed = keptFor('unconfirmed', 'it was never confirmed as this task\'s worktree');
      if (taskIdOfWorktreePath(platform, worktreePath) !== removal.taskId || api.basename(worktrees) !== '.worktrees') return keep(unconfirmed);
      // A worktree that was made and has lost its `.git` is what a removal left half way: git there would speak of the
      // repository around it.
      if (branch !== null && await transport.files().stat(api.join(worktreePath, '.git'), { followLinks: false }) === null) {
        return keep(keptFor('partly_removed', 'it is only partly removed: look at what is left, delete the folder by hand and run git worktree prune', worktreePath));
      }
      const service = this.deps.worktreeServiceFactory.create(transport);
      const reason = await this.deps.folders.whileUnused(server.name, transport.files(), worktreePath, removal, async () => {
        if (branch === null) {
          // The hub went away before it wrote down that the worktree was made: what git says is there is held to the plan.
          if (plannedBranch === null) return unconfirmed;
          if (await service.takeUpPlanned(api.dirname(worktrees), worktreePath, plannedBranch) === 'absent') return null;
        }
        const repoDir = api.dirname(worktrees);
        // Asked for by a person, the branch stays; a removal by itself may drop it.
        if (!due) return service.removeIfClean(repoDir, worktreePath, true);
        if (branch === null) return unconfirmed;
        const place = { path: worktreePath, branch, repoDir, transport };
        const held = await due.keeps(place) ?? await service.removeIfClean(repoDir, worktreePath, false);
        if (held === null) await due.removed(place);
        return held;
      });
      return reason === null ? 'removed' : keep(reason);
    } catch (e) {
      const { message } = e as Error;
      return keep(keptFor('check_failed', message, message));
    }
  }
}
