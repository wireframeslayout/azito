import type { RunRef } from '../../runs/Run';
import type { ExecutionLog, IExecutionLogRepository, LogType } from '../ExecutionLog';
import type { ITaskDecisionRepository, ITaskRepository, Task } from '../Task';
import type { TaskStatus } from '../TaskStatus';

type RunMethods =
  | 'continueRun' | 'isReplaced' | 'recordSnapshot' | 'approveSnapshot' | 'findForWindow' | 'findByRun' | 'currentRun' | 'prepareRun' | 'startRun' | 'update' | 'updateRun' | 'updateStatus' | 'updateCurrentPhase' | 'rejectPlan'
  | 'touch' | 'consumePendingApproval' | 'recordExecutionGateBlock' | 'preApproveExecution' | 'clearTmuxWindowIfMatches'
  | 'updateStatusIfWindowMatches' | 'updateLatestRunStatus' | 'findThreadTask' | 'findOwnTitle';

/** A fake task repository that knows tasks only: what a test of an operation's own behaviour needs to look at. */
export interface TaskKeyedRepo extends Omit<ITaskRepository, RunMethods> {
  update(id: number, data: Partial<Task>): void;
  updateStatus(id: number, status: TaskStatus): void;
  updateCurrentPhase(id: number, phase: string | null): void;
  touch(id: number): void;
  consumePendingApproval(id: number, fields: Parameters<ITaskRepository['consumePendingApproval']>[1]): boolean;
  recordExecutionGateBlock(id: number, fields: Parameters<ITaskRepository['recordExecutionGateBlock']>[1]): boolean;
  preApproveExecution(id: number, fingerprintHash: string): boolean;
  clearTmuxWindowIfMatches(id: number, expectedWindowName: string): boolean;
  updateStatusIfWindowMatches(
    id: number, expectedWindowName: string, status: TaskStatus, tokenId: number,
    extraFields?: { worktreePath: string | null; worktreeBranch: string | null },
  ): boolean;
  recordDecisionTransition?: ITaskDecisionRepository['recordDecisionTransition'];
  rejectPlanWithLog?: ITaskDecisionRepository['rejectPlanWithLog'];
}

/** The one run each task of such a fake has. */
export function runOf(taskId: number): RunRef {
  return { taskId, runId: taskId };
}

/**
 * Gives a task-keyed fake the run-keyed interface, for tests with one run per task. That a write reaches the right one of
 * several runs is the real repository's to show, not a fake's. Methods are looked up at call time, so a test may replace them.
 */
export function runKeyed(fake: TaskKeyedRepo): ITaskRepository {
  const overrides: Pick<ITaskRepository, RunMethods> = {
    findForWindow: () => null,
    findOwnTitle: (id) => fake.findById(id)?.title ?? null,
    recordSnapshot: () => null,
    approveSnapshot: () => {},
    findByRun: (run) => fake.findById(run.taskId),
    findThreadTask: (id) => {
      const task = fake.findById(id);
      return task && { ...task, threadOrigin: null, hasRun: true };
    },
    currentRun: runOf,
    continueRun: runOf,
    // No run replaces another in a fake, unless the test says so.
    isReplaced: (run) => (fake as unknown as Partial<ITaskRepository>).isReplaced?.(run) ?? false,
    prepareRun: runOf,
    startRun: runOf,
    update: (id, data) => fake.update(id, data as Partial<Task>),
    updateRun: (run, data) => fake.update(run.taskId, data),
    updateStatus: (run, status) => fake.updateStatus(run.taskId, status),
    updateLatestRunStatus: (taskId, status) => {
      fake.updateStatus(taskId, status);
      return true;
    },
    updateCurrentPhase: (run, phase) => fake.updateCurrentPhase(run.taskId, phase),
    rejectPlan: (run, planMarkdown, _answerId) => {
      const task = fake.findById(run.taskId);
      if (!task || task.status !== 'phase_review' || task.planMarkdown !== planMarkdown) return false;
      fake.update(run.taskId, { status: 'failed' });
      return true;
    },
    touch: (run) => fake.touch(run.taskId),
    consumePendingApproval: (run, fields) => fake.consumePendingApproval(run.taskId, fields),
    recordExecutionGateBlock: (run, fields) => fake.recordExecutionGateBlock(run.taskId, fields),
    preApproveExecution: (run, hash) => fake.preApproveExecution(run.taskId, hash),
    clearTmuxWindowIfMatches: (run, name) => fake.clearTmuxWindowIfMatches(run.taskId, name),
    updateStatusIfWindowMatches: (run, name, status, tokenId, extra) => (extra
      ? fake.updateStatusIfWindowMatches(run.taskId, name, status, tokenId, extra)
      : fake.updateStatusIfWindowMatches(run.taskId, name, status, tokenId)),
  };
  return new Proxy(fake, {
    get: (target, property, receiver) => (property in overrides
      ? overrides[property as RunMethods]
      : Reflect.get(target, property, receiver)),
  }) as unknown as ITaskRepository;
}

/** A fake execution log that knows tasks only. */
export interface TaskKeyedLog {
  append(taskId: number | null, unitId: number, type: LogType, content: unknown): unknown;
  findByTask?(taskId: number): ExecutionLog[];
}

/** The same for the execution log: every line is the current run's. */
export function runKeyedLog(fake: TaskKeyedLog): IExecutionLogRepository {
  const overrides = {
    append: (run: RunRef, unitId: number, type: LogType, content: unknown): boolean => {
      fake.append(run.taskId, unitId, type, content);
      return true;
    },
    findByRun: (run: RunRef): ExecutionLog[] => fake.findByTask?.(run.taskId) ?? [],
  };
  return new Proxy(fake, {
    get: (target, property, receiver) => (property in overrides
      ? overrides[property as keyof typeof overrides]
      : Reflect.get(target, property, receiver)),
  }) as unknown as IExecutionLogRepository;
}

/** Route options or dependencies of an operation, holding such a fake where the repository goes. */
export type WithTaskKeyedRepo<T> = Omit<T, 'taskRepo'> & { taskRepo: TaskKeyedRepo };

/** The options as the code under test takes them. The original keeps the fake, for assertions on it. */
export function withRunKeys<T extends { taskRepo: unknown }>(options: T): Omit<T, 'taskRepo'> & { taskRepo: ITaskRepository } {
  const { logRepo } = options as T & { logRepo?: TaskKeyedLog };
  return { ...options, ...(logRepo ? { logRepo: runKeyedLog(logRepo) } : {}), taskRepo: runKeyed(options.taskRepo as TaskKeyedRepo) };
}
