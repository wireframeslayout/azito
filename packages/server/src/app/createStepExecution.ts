import type { SqliteDatabase } from '../shared/db/Database';
import type { ITaskRepository } from '../modules/tasks/Task';
import type { Sessions } from '../modules/sessions/createSessions';
import { SessionStepRuntime } from '../modules/workflows/steps/runtime/SessionStepRuntime';
import { SqliteStepSessionRepository } from '../modules/workflows/steps/runtime/SqliteStepSessionRepository';
import { StepEndWatcher } from '../modules/workflows/steps/runtime/StepEndWatcher';
import { StepSender } from '../modules/workflows/steps/runtime/StepSender';
import { StepWorkspace, type StepWorkspaceDeps } from '../modules/workflows/steps/runtime/StepWorkspace';
import { StepRunner } from '../modules/workflows/steps/StepRunner';
import type { StepEnd } from '../modules/workflows/steps/StepRuntime';
import { stepConversations } from './stepConversations';

export interface StepExecutionTiming {
  /** How long nothing has to happen before an agent that did not report is taken to have finished. */
  quietMs: number;
  /** How long what an agent scheduled is waited for. */
  scheduleMs: number;
  /** How often a step waiting for a place tries again. */
  retryMs: number;
  /** How long a conversation gets to stop what it does before its process is ended. */
  haltMs: number;
  /** How long a cancel waits for a conversation to stop. */
  stopMs: number;
}

export const DEFAULT_STEP_TIMING: StepExecutionTiming = { quietMs: 5_000, scheduleMs: 24 * 60 * 60_000, retryMs: 30_000, haltMs: 10_000, stopMs: 60_000 };

export interface StepExecutionDeps extends Omit<StepWorkspaceDeps, 'taskRepo'> {
  db: SqliteDatabase;
  taskRepo: ITaskRepository;
  sessions: Pick<Sessions, 'service' | 'events'>;
  timing: StepExecutionTiming;
}

/** The workflow steps carried out by the hub's conversations. */
export function createStepExecution(deps: StepExecutionDeps): { runner: StepRunner; close(): void } {
  const { db, timing, warn } = deps;
  const conversations = stepConversations(deps.sessions.service, deps.sessions.events, timing.haltMs);
  const rows = new SqliteStepSessionRepository(db);
  const sender = new StepSender(conversations, rows, timing.retryMs);
  const watcher: StepEndWatcher = new StepEndWatcher({
    conversations,
    rows,
    sender,
    warn,
    quietMs: timing.quietMs,
    scheduleMs: timing.scheduleMs,
    stopMs: timing.stopMs,
    // The runner is made below, from the runtime that needs this watcher.
    steps: {
      onEnd: (rowId: number, end: StepEnd): Promise<void> => runner.onEnd(rowId, end),
      withdrawQuestion: (rowId: number, questionId: string): Promise<void> => runner.withdrawQuestion(rowId, questionId),
    },
  });
  const runtime: SessionStepRuntime = new SessionStepRuntime({
    db, conversations, rows, sender, watcher, taskRepo: deps.taskRepo, workspace: new StepWorkspace(deps), stopMs: timing.stopMs,
  });
  const runner: StepRunner = new StepRunner(db, runtime);
  return { runner, close: () => watcher.close() };
}
