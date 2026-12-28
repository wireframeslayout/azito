import type { Principal } from '../../shared/auth/Principal';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import type { IProjectRepository } from '../projects/Project';
import type { IWindowRepository } from '../windows/Window';
import type { ThreadRunCloser } from '../threads/ThreadArchiveService';
import { ThreadError } from '../threads/Thread';
import type { IExecutionLogRepository } from './ExecutionLog';
import type { ITaskRepository, Task, ThreadTask } from './Task';
import { resolveUnitId } from './execution/TaskExecutionEnv';
import type { ExecuteTaskUseCase } from './execution/ExecuteTaskUseCase';
import { denyPendingApproval } from './execution/ExecutionApprovalDecision';
import type { TaskCleanupService } from './TaskCleanupService';

export interface TaskThreadRunCloserDeps {
  taskRepo: ITaskRepository;
  taskCleanupService: TaskCleanupService;
  executeTaskUseCase: ExecuteTaskUseCase;
  windowRepo: IWindowRepository;
  projectRepo: IProjectRepository;
  logRepo: IExecutionLogRepository;
  auditLog: AuditLogService;
  log: { warn: (msg: string) => void };
}

/** The task side of archiving a thread: stop the run, clean up, and set the status that drives `tasks.archived_at`. */
export class TaskThreadRunCloser implements ThreadRunCloser {
  constructor(private readonly deps: TaskThreadRunCloserDeps) {}

  assertCloseable(threadId: number): void {
    const task = this.projectTask(this.deps.taskRepo.findThreadTask(threadId));
    if (task) this.deps.taskCleanupService.assertWindowCloseable(task);
  }

  async close(threadId: number, principal: Principal): Promise<void> {
    const row = this.deps.taskRepo.findThreadTask(threadId);
    if (!row) return;
    const task = this.projectTask(row);
    if (!task) {
      this.deps.taskRepo.updateLatestRunStatus(threadId, 'archived');
      return;
    }
    if (task.status === 'archived') return;
    if (task.status === ('pending_approval' as Task['status'])) await this.denyPendingApproval(task, threadId, principal);
    await this.closeTask(task, threadId);
  }

  reopen(threadId: number): void {
    if (!this.deps.taskRepo.findThreadTask(threadId)) return;
    this.deps.taskRepo.updateLatestRunStatus(threadId, 'open');
  }

  private projectTask(row: ThreadTask | null): Task | null {
    return row && row.projectId !== null ? { ...row, projectId: row.projectId } : null;
  }

  private async denyPendingApproval(task: Task, threadId: number, principal: Principal): Promise<void> {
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
      'archived',
      principal,
      'failed',
    );
    if (!outcome.consumed) {
      throw new ThreadError('approval_conflict', `Task ${threadId}'s pending approval was already resolved by a concurrent request`);
    }
  }

  private async closeTask(task: Task, threadId: number): Promise<void> {
    const { executeTaskUseCase, taskCleanupService, windowRepo, taskRepo } = this.deps;
    executeTaskUseCase.stopByTaskId(threadId);
    await taskCleanupService.closeWindow(task, this.deps.log);
    await taskCleanupService.cleanup(task, this.deps.log);
    for (const win of windowRepo.findByTask(threadId)) windowRepo.remove(win.id);
    taskRepo.updateRun(taskRepo.currentRun(threadId), { status: 'archived' });
  }
}
