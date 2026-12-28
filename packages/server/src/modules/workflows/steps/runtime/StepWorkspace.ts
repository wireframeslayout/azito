import fs from 'fs/promises';
import path from 'path';
import type { SqliteDatabase } from '../../../../shared/db/Database';
import { KeyedMutex } from '../../../../shared/keyedMutex';
import type { RunRef } from '../../../runs/Run';
import { writeStepsRun } from '../../../runs/runWrite';
import type { IServerRepository, ServerConfig } from '../../../servers/Server';
import { resolveSidekickNodeOnHost } from '../../../sidekicks/SidekickSyncService';
import type { ITaskRepository, TaskRunUpdate } from '../../../tasks/Task';
import { createTaskWorktree, type TaskWorktreeDeps } from '../../../tasks/execution/TaskWorktreeSetup';
import type { StepStart } from '../StepRuntime';
import type { StepPlace } from './stepPrompt';

export interface StepWorkspaceDeps extends Omit<TaskWorktreeDeps, 'taskRepo' | 'appendLog'> {
  db: SqliteDatabase;
  taskRepo: Pick<ITaskRepository, 'findByRun' | 'update'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  dataDir: string;
  warn(message: string): void;
}

export interface PreparedWorkspace extends StepPlace {
  cwd: string;
  server: ServerConfig;
}

/** Where the steps of a run work: one worktree for the run, made before its first step, and the files of their skills. */
export class StepWorkspace {
  private locks = new KeyedMutex();

  constructor(private deps: StepWorkspaceDeps) {}

  /** Steps that run beside each other ask at once: the worktree is made by the first. */
  prepare(step: StepStart): Promise<PreparedWorkspace> {
    return this.locks.withLock(String(step.runId), async () => {
      const name = step.target.server.name;
      const server = name === null ? null : this.deps.serverRepo.findByName(name);
      if (!server) throw new Error(`server_unsupported: server "${name}" is not registered`);
      const run = { taskId: step.taskId, runId: step.runId };
      const worktree = await this.worktree(step, run, server);
      return {
        server,
        cwd: worktree.path,
        branch: worktree.branch,
        skillDir: await this.writeSkill(step),
        node: await resolveSidekickNodeOnHost(step.skill, server, this.deps.transportFactory),
      };
    });
  }

  /** Made once: after that it is only looked for, and never made again over what was there. */
  private async worktree(step: StepStart, run: RunRef, server: ServerConfig): Promise<{ path: string; branch: string }> {
    const task = this.deps.taskRepo.findByRun(run);
    if (!task) throw new Error(`Task ${run.taskId} is gone`);
    if (task.worktreePath !== null && task.worktreeBranch !== null) {
      const worktrees = this.deps.worktreeServiceFactory.create(this.deps.transportFactory.getTransport(server));
      if (await worktrees.exists(task.worktreePath)) return { path: task.worktreePath, branch: task.worktreeBranch };
      throw new Error(`worktree_missing: ${task.worktreePath} is not there any more`);
    }
    const { target } = step;
    const workingDir = target.task.workingDirectory || target.server.workingDirectory;
    if (!workingDir) throw new Error('no_working_directory: the run has no folder to work in');
    if (!target.branches.base) throw new Error('no_base_branch: the run has no branch to work from');
    const files = this.deps.transportFactory.getTransport(server).files();
    const planned = task.worktreePath ?? await this.claim(run, server, workingDir, task.id);
    const made = await createTaskWorktree(this.worktreeDeps(), {
      run,
      server,
      task: { id: task.id, title: target.task.title, branch: target.branches.work || null, worktreePath: planned, worktreeBranch: null },
      unitId: null,
      workerType: 'claude',
      workingDir,
      allowedRoot: target.server.workingDirectory,
      baseBranch: target.branches.base,
      distStatus: null,
      slug: null,
    }, async () => {
      // Nothing left there: the place is let go of. What a cut-off creation left stays this run's, to be made again.
      if (planned !== null && await files.stat(planned) === null) this.recordPath(run, null);
    });
    return { path: made.path, branch: made.branch };
  }

  /**
   * Writes down where the worktree is about to be made, so that one a stop of the hub leaves half made is known to be this
   * run's. Only a place that is free is taken: what is there already may be someone else's. Null when it is not free.
   */
  private async claim(run: RunRef, server: ServerConfig, workingDir: string, taskId: number): Promise<string | null> {
    const transport = this.deps.transportFactory.getTransport(server);
    const path = await this.deps.worktreeServiceFactory.create(transport).plannedPath(workingDir, taskId);
    if (await transport.files().stat(path) !== null) return null;
    this.recordPath(run, path);
    return path;
  }

  private recordPath(run: RunRef, worktreePath: string | null): void {
    writeStepsRun(this.deps.db, run, () => this.deps.db.prepare('UPDATE runs SET worktree_path = ? WHERE id = ?')
      .run(worktreePath, run.runId));
  }

  /** The worktree step writes on a run of the new execution system, which only its own door takes. */
  private worktreeDeps(): TaskWorktreeDeps {
    const { db, taskRepo, warn } = this.deps;
    return {
      ...this.deps,
      taskRepo: {
        update: (id, data) => taskRepo.update(id, data),
        updateRun: (run: RunRef, { worktreePath, worktreeBranch }: TaskRunUpdate) => {
          writeStepsRun(db, run, () => db.prepare('UPDATE runs SET worktree_path = ?, worktree_branch = ? WHERE id = ?')
            .run(worktreePath, worktreeBranch, run.runId));
        },
      },
      appendLog: (run, _unitId, type, content) => {
        if (type === 'command') warn(`[steps] run ${run.runId}: ${JSON.stringify(content)}`);
      },
    };
  }

  /** The skill as the run's snapshot holds it, whatever the package is now. */
  private async writeSkill(step: StepStart): Promise<string> {
    const dir = path.join(this.deps.dataDir, 'run-skills', String(step.runId), step.skill.name);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    for (const file of step.skill.files) {
      const target = path.join(dir, file.path);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, file.content);
      await fs.chmod(target, file.executable ? 0o700 : 0o600);
    }
    return dir;
  }
}
