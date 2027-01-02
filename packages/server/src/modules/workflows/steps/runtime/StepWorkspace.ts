import { generateTaskSlug } from '../../../tasks/execution/generateTaskSlug';
import fs from 'fs/promises';
import path from 'path';
import type { SqliteDatabase } from '../../../../shared/db/Database';
import { KeyedMutex } from '../../../../shared/keyedMutex';
import type { RunRef } from '../../../runs/Run';
import { writeStepsRun } from '../../../runs/runWrite';
import type { IServerRepository, ServerConfig } from '../../../servers/Server';
import { resolveSidekickNodeOnHost } from '../../../sidekicks/SidekickSyncService';
import type { ITaskRepository, TaskRunUpdate } from '../../../tasks/Task';
import { createTaskWorktree, recordTaskWorktree, type TaskWorktreeDeps, type TaskWorktreeRequest } from '../../../tasks/execution/TaskWorktreeSetup';
import { hostPathFor } from '@azito/shared';
import { assertDirectoryContained } from '../../../git/PathContainment';
import { normalizeBranchRef } from '../../../git/assertSafeGitArgs';
import { baseCommitProblem } from '../../../git/baseCommit';
import { runGit } from '../../../git/runGit';
import type { WorktreeInfo } from '../../../git/IWorktreeService';
import { taskResourceName } from '../../../../shared/resourceNames';
import type { StepStart } from '../StepRuntime';
import type { StepPlace } from './stepPrompt';
import { writeSkillFile } from './writeSkillFile';

export interface StepWorkspaceDeps extends Omit<TaskWorktreeDeps, 'taskRepo' | 'appendLog'> {
  db: SqliteDatabase;
  taskRepo: Pick<ITaskRepository, 'findByRun' | 'findOwnTitle' | 'update' | 'stepsHold'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  dataDir: string;
  warn(message: string): void;
}

interface Place {
  path: string;
  branch: string;
}

/** The name a worktree's branch is given when the task asks for none (as the worktree service names it). */
const autoBranch = (taskId: number, slug: string): string => `task/${taskResourceName(taskId)}-${slug}`;

export interface RunWorktree extends Place {
  server: ServerConfig;
}

export interface PreparedWorkspace extends StepPlace {
  cwd: string;
  server: ServerConfig;
}

/** Where the steps of a run work: one worktree for the run, made before its first step, and the files of their skills. */
export class StepWorkspace {
  private locks = new KeyedMutex();
  /** One worktree at a time: git does not promise to refuse the same branch to two that are made at once. */
  private creations = new KeyedMutex();

  constructor(private deps: StepWorkspaceDeps) {}

  /**
   * The run's worktree, made when it is not there yet; no conversation is needed for it. Calls that come at once make one.
   */
  ensureWorktree(run: RunRef, target: StepStart['target']): Promise<RunWorktree> {
    return this.locks.withLock(String(run.runId), async () => {
      const name = target.server.name;
      const server = name === null ? null : this.deps.serverRepo.findByName(name);
      if (!server) throw new Error(`server_unsupported: server "${name}" is not registered`);
      return { server, ...await this.worktree(run, target, server) };
    });
  }

  async prepare(step: StepStart): Promise<PreparedWorkspace> {
    const { server, path: cwd, branch } = await this.ensureWorktree({ taskId: step.taskId, runId: step.runId }, step.target);
    // Steps that run beside each other write the same files.
    return this.locks.withLock(String(step.runId), async () => ({
      server,
      cwd,
      branch,
      skillDir: await this.writeSkill(step),
      node: await resolveSidekickNodeOnHost(step.skill, server, this.deps.transportFactory),
    }));
  }

  /**
   * Throws unless the run's worktree is where it was written down (no link to somewhere else), a worktree of the run's
   * repository, and on the run's branch. Asked before anything is said to a conversation, at every step: a step that
   * changed the branch stops the next one for a person.
   */
  async assertPlace(run: RunRef, target: StepStart['target']): Promise<void> {
    const task = this.deps.taskRepo.findByRun(run);
    const name = target.server.name;
    const server = name === null ? null : this.deps.serverRepo.findByName(name);
    const workingDir = target.task.workingDirectory || target.server.workingDirectory;
    if (!task?.worktreePath || !task.worktreeBranch || !server || !workingDir) throw new Error('worktree_missing: the run has no worktree');
    const transport = this.deps.transportFactory.getTransport(server);
    const files = transport.files();
    const api = hostPathFor(files.platform);
    const path = task.worktreePath;
    const real = await files.realpath(path).catch(() => null);
    if (real === null) throw new Error(`worktree_missing: ${path} is not there any more`);
    if (!api.samePath(real, path)) throw new Error(`worktree_moved: ${path} now leads to ${real}`);
    const entries = await this.deps.worktreeServiceFactory.create(transport).list(workingDir);
    const entry = entries.find((candidate) => api.samePath(candidate.path, real));
    if (!entry) throw new Error(`worktree_missing: ${path} is not a worktree of the run's repository`);
    if (entry.branch !== task.worktreeBranch) {
      throw new Error(`branch_changed: ${path} is on ${entry.branch ?? 'no branch'}, not on ${task.worktreeBranch}`);
    }
  }

  /** Made once: after that it is only looked for, and never made again over what was there. */
  private async worktree(run: RunRef, target: StepStart['target'], server: ServerConfig): Promise<Place> {
    const task = this.deps.taskRepo.findByRun(run);
    if (!task) throw new Error(`Task ${run.taskId} is gone`);
    const transport = this.deps.transportFactory.getTransport(server);
    if (task.worktreePath !== null && task.worktreeBranch !== null) {
      await this.assertPlace(run, target);
      return { path: task.worktreePath, branch: task.worktreeBranch };
    }
    const workingDir = target.task.workingDirectory || target.server.workingDirectory;
    if (!workingDir) throw new Error('no_working_directory: the run has no folder to work in');
    if (!target.branches.base) throw new Error('no_base_branch: the run has no branch to work from');
    const request: TaskWorktreeRequest = {
      run,
      server,
      task: { id: task.id, title: target.task.title, branch: target.branches.work || null, worktreePath: null, worktreeBranch: null },
      unitId: null,
      workerType: 'claude',
      workingDir,
      allowedRoot: target.server.workingDirectory,
      baseBranch: target.branches.base,
      baseCommit: target.branches.baseCommit,
      distStatus: null,
      slug: null,
      rules: { keptBranches: this.deps.taskRepo.stepsHold(task.id)?.branches ?? [], exclusive: true },
    };
    return this.creations.withLock('worktree', () => this.create(request, task.worktreePath));
  }

  private async create(request: TaskWorktreeRequest, written: string | null): Promise<Place> {
    const { run } = request;
    const planned = written === null ? await this.claim(request) : { path: written, branch: this.plannedBranch(run) };
    if (planned !== null) {
      const there = await this.takeUp(request, planned);
      if (there !== null) return there;
    }
    return this.make(request, planned);
  }

  private async make(request: TaskWorktreeRequest, planned: Place | null): Promise<Place> {
    const files = this.deps.transportFactory.getTransport(request.server).files();
    const made = await createTaskWorktree(this.worktreeDeps(), {
      ...request,
      // The name written down with the place is the one made: a slug made again may differ.
      slug: planned === null || request.task.branch !== null ? null : planned.branch.slice(autoBranch(request.task.id, '').length),
    }, async () => {
      // Nothing left there: the place is let go of. What a cut-off creation left stays written down, to be looked at.
      if (planned !== null && await files.stat(planned.path) === null) this.writeClaim(request.run, null);
    });
    await this.writeStart(request, made);
    return { path: made.path, branch: made.branch };
  }

  /**
   * What the worktree just made started from, before anything has worked in it: the commit it is at, which tells later
   * whether the run committed, and whether its branch was made for it. Without them nothing is cleared away by itself.
   */
  private async writeStart({ run, server }: TaskWorktreeRequest, { path, madeBranch }: WorktreeInfo): Promise<void> {
    const head = await runGit(this.deps.transportFactory.getTransport(server), path, ['rev-parse', '--verify', 'HEAD']);
    if (head.exitCode !== 0) {
      this.deps.warn(`[steps] run ${run.runId}: the commit its worktree was made from could not be read`);
      return;
    }
    writeStepsRun(this.deps.db, run, () => this.deps.db.prepare('UPDATE runs SET worktree_base_commit = ?, worktree_made_branch = ? WHERE id = ?')
      .run(head.stdout.trim(), madeBranch ? 1 : 0, run.runId));
  }

  /**
   * What a stop of the hub left where the worktree was to be made: the finished worktree is gone on with, as it is. Null when
   * it is still to be made. Anything else is left alone, and the place is no longer called this run's.
   */
  private async takeUp(request: TaskWorktreeRequest, planned: Place): Promise<Place | null> {
    const { server, workingDir, allowedRoot, run } = request;
    const worktrees = this.deps.worktreeServiceFactory.create(this.deps.transportFactory.getTransport(server));
    let path = planned.path;
    try {
      if (await worktrees.takeUpPlanned(workingDir, path, planned.branch) === 'absent') return null;
      if (allowedRoot) {
        path = await assertDirectoryContained(this.deps.transportFactory.getFileOps(server), { target: path, allowedRoot }, 'worktree path');
      }
    } catch (err) {
      this.writeClaim(run, null);
      throw new Error(`worktree_not_taken: ${err instanceof Error ? err.message : String(err)}`);
    }
    await recordTaskWorktree(this.worktreeDeps(), request, { path, branch: planned.branch });
    return { path, branch: planned.branch };
  }

  /**
   * Writes down where the worktree is about to be made and on which branch, so that what a stop of the hub leaves there can
   * be told. Only a free place is taken: what is there already may be someone else's. Null when it is not free.
   */
  private async claim({ run, server, workingDir, task, baseCommit }: TaskWorktreeRequest): Promise<Place | null> {
    const transport = this.deps.transportFactory.getTransport(server);
    if (baseCommit !== undefined) {
      const named = task.branch ? normalizeBranchRef(task.branch) : null;
      const refusal = await baseCommitProblem(transport, workingDir, baseCommit, named);
      if (refusal) throw new Error(`${refusal.code}: ${refusal.message}`);
    }
    const path = await this.deps.worktreeServiceFactory.create(transport).plannedPath(workingDir, task.id);
    if (await transport.files().stat(path) !== null) return null;
    const branch = task.branch ? normalizeBranchRef(task.branch) : autoBranch(task.id, await generateTaskSlug(this.deps.taskRepo, this.deps.contentExtractor, task));
    const planned = { path, branch };
    this.writeClaim(run, planned);
    return planned;
  }

  private writeClaim(run: RunRef, planned: Place | null): void {
    writeStepsRun(this.deps.db, run, () => this.deps.db.prepare('UPDATE runs SET worktree_path = ?, worktree_planned_branch = ? WHERE id = ?')
      .run(planned?.path ?? null, planned?.branch ?? null, run.runId));
  }

  private plannedBranch(run: RunRef): string {
    const { branch } = this.deps.db.prepare('SELECT worktree_planned_branch AS branch FROM runs WHERE id = ?').get(run.runId) as { branch: string | null };
    if (branch === null) throw new Error('worktree_not_taken: a place is written down without its branch');
    return branch;
  }

  /** The worktree step writes on a run of the new execution system, which only its own door takes. */
  private worktreeDeps(): TaskWorktreeDeps {
    const { db, taskRepo, warn } = this.deps;
    return {
      ...this.deps,
      taskRepo: {
        findOwnTitle: (id) => taskRepo.findOwnTitle(id),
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
    for (const file of step.skill.files) await writeSkillFile(dir, file);
    return dir;
  }
}
