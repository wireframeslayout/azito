import type { Principal } from '../../shared/auth/Principal';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import type { IProjectRepository } from '../projects/Project';
import type { IWindowRepository } from '../windows/Window';
import type { KeptPath, ThreadRunCloser } from '../threads/ThreadArchiveService';
import { ThreadError } from '../threads/Thread';
import type { IExecutionLogRepository } from './ExecutionLog';
import type { ITaskRepository, Task, ThreadTask } from './Task';
import { resolveUnitId } from './execution/TaskExecutionEnv';
import type { ExecuteTaskUseCase } from './execution/ExecuteTaskUseCase';
import { denyPendingApproval } from './execution/ExecutionApprovalDecision';
import { appendLogAndEmit } from './execution/AppendLog';
import type { TaskCleanupService } from './TaskCleanupService';
import type { RunRef } from '../runs/Run';
import { assertNotOwnedByBatch } from '../runs/runEngine';

export interface TaskThreadRunCloserDeps {
  taskRepo: ITaskRepository;
  taskCleanupService: TaskCleanupService;
  executeTaskUseCase: ExecuteTaskUseCase;
  windowRepo: IWindowRepository;
  projectRepo: IProjectRepository;
  logRepo: IExecutionLogRepository;
  auditLog: AuditLogService;
  log: { warn: (msg: string) => void };
  /** Stops the workflow runs of a task; resolves with what is not known to have stopped. */
  stopStepRuns(taskId: number): Promise<string[]>;
}

/** The task side of archiving a thread: stop the run, clean up, and set the status that drives `tasks.archived_at`. */
export class TaskThreadRunCloser implements ThreadRunCloser {
  constructor(private readonly deps: TaskThreadRunCloserDeps) {}

  holdsBatch(threadId: number): boolean {
    return this.deps.taskRepo.holdsBatch(threadId);
  }

  assertCloseable(threadId: number, stoppingBatch?: number): void {
    const owner = this.deps.taskRepo.batchOwner(threadId);
    assertNotOwnedByBatch(threadId, owner === stoppingBatch ? null : owner);
    const task = this.projectTask(this.deps.taskRepo.findThreadTask(threadId));
    if (task) this.deps.taskCleanupService.assertWindowCloseable(task);
  }

  stopSteps(threadId: number): Promise<string[]> {
    return this.deps.stopStepRuns(threadId);
  }

  async close(threadId: number, principal: Principal): Promise<KeptPath | void> {
    const row = this.deps.taskRepo.findThreadTask(threadId);
    if (!row) return;
    const task = this.projectTask(row);
    // A thread that never ran is given no run here: it would enter the task lists.
    if (!task || (row.threadOrigin !== null && !row.hasRun)) {
      this.deps.taskRepo.updateLatestRunStatus(threadId, 'archived');
      return;
    }
    if (task.status === 'archived') return;
    if (task.status !== ('pending_approval' as Task['status'])) return this.closeTask(task, threadId);
    const run = this.deps.taskRepo.currentRun(threadId);
    const unitId = await this.denyPendingApproval(task, threadId, principal);
    let kept: KeptPath | void;
    try {
      kept = await this.closeTask(task, threadId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emitStatusChange(run, unitId, { status: 'failed', reason: 'execution_denied', message });
      throw err;
    }
    this.emitStatusChange(run, unitId, { status: 'archived', reason: 'execution_denied' });
    return kept;
  }

  reopen(threadId: number): void {
    const row = this.deps.taskRepo.findThreadTask(threadId);
    if (!row || (row.hasRun && row.runEngine === 'steps')) return;
    this.deps.taskRepo.updateLatestRunStatus(threadId, 'open');
  }

  private projectTask(row: ThreadTask | null): Task | null {
    return row && row.projectId !== null ? { ...row, projectId: row.projectId } : null;
  }

  private emitStatusChange(run: RunRef, unitId: number | null, content: unknown): void {
    if (unitId === null) return;
    appendLogAndEmit(this.deps.logRepo, this.deps.executeTaskUseCase.events, run, unitId, 'status_change', content);
  }

  private async denyPendingApproval(task: Task, threadId: number, principal: Principal): Promise<number | null> {
    const project = this.deps.projectRepo.findById(task.projectId);
    const unitId = resolveUnitId(task, project);
    const outcome = denyPendingApproval(
      {
        taskRepo: this.deps.taskRepo,
        logRepo: this.deps.logRepo,
        executeTaskUseCase: this.deps.executeTaskUseCase,
        auditLog: this.deps.auditLog,
      },
      task,
      unitId,
      null,
      'archived',
      principal,
      'failed',
      false,
    );
    if (!outcome.consumed) {
      throw new ThreadError('approval_conflict', `Task ${threadId}'s pending approval was already resolved by a concurrent request`);
    }
    return unitId;
  }

  private async closeTask(task: Task, threadId: number): Promise<KeptPath | void> {
    const { executeTaskUseCase, taskCleanupService, windowRepo, taskRepo } = this.deps;
    executeTaskUseCase.stopByTaskId(threadId);
    await taskCleanupService.closeWindow(task, this.deps.log);
    const { kept } = await taskCleanupService.cleanup(task, this.deps.log);
    for (const win of windowRepo.findByTask(threadId)) windowRepo.remove(win.id);
    taskRepo.updateRun(taskRepo.currentRun(threadId), { status: 'archived' });
    if (!kept) return undefined;
    const { unverifiable: _unverifiable, ...left } = kept;
    return left;
  }
}
