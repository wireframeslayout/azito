import type { SqliteDatabase } from '../shared/db/Database';
import type { GitDiffService } from '../modules/git/GitDiffService';
import type { RunRef } from '../modules/runs/Run';
import type { ITaskRepository } from '../modules/tasks/Task';
import type { TaskStatus } from '../modules/tasks/TaskStatus';
import type { StepToolServices } from '../modules/mcp/stepTools';
import type { Sessions } from '../modules/sessions/createSessions';
import type { StepReports } from '../modules/workflows/steps/runtime/StepReports';
import { ReadOnlyGuard } from '../modules/workflows/steps/runtime/ReadOnlyGuard';
import { SessionStepRuntime } from '../modules/workflows/steps/runtime/SessionStepRuntime';
import { SqliteStepSessionRepository } from '../modules/workflows/steps/runtime/SqliteStepSessionRepository';
import { StepEndWatcher } from '../modules/workflows/steps/runtime/StepEndWatcher';
import { StepSender } from '../modules/workflows/steps/runtime/StepSender';
import { StepWorkspace, type StepWorkspaceDeps } from '../modules/workflows/steps/runtime/StepWorkspace';
import { recoverRuns } from '../modules/workflows/steps/recovery/recoverRuns';
import { SqliteStepsRunStore } from '../modules/workflows/steps/SqliteStepsRunStore';
import { StepRunner } from '../modules/workflows/steps/StepRunner';
import type { StepEnd } from '../modules/workflows/steps/StepRuntime';
import { KindStepRuntime } from '../modules/workflows/steps/KindStepRuntime';
import { unavailableStepPartner } from '../modules/workflows/steps/unavailableStepPartner';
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
  /** How the worktree of a read-only step is read before and after it. */
  git: Pick<GitDiffService, 'getTreeState' | 'getTreeChanges'>;
  /** Told when what waits for a person may be different, and of a run's status when it moved. */
  changed: (run: RunRef, moved: TaskStatus | null) => void;
}

export interface StepExecution {
  runner: StepRunner;
  /** Takes up what a restart of the hub left. Called once the conversations have been picked up. */
  recover(): Promise<void>;
  /** The hub stops: what is waited for is let go of, and nothing more is written. */
  close(): void;
}

/**
 * `step_report` as the hub takes it. An agent may report before the hub, started again, has read that its message was
 * begun: what the runner wrote is taken in first.
 */
export function stepToolServices(reports: StepReports, catchUp: (sessionId: number) => Promise<void>): StepToolServices {
  return {
    hasRunningStep: (sessionId) => reports.hasRunningStep(sessionId),
    report: async (sessionId, input) => {
      if (reports.awaitsBegin(sessionId)) await catchUp(sessionId);
      return reports.report(sessionId, input);
    },
  };
}

/** The workflow steps carried out by the hub's conversations. */
export function createStepExecution(deps: StepExecutionDeps): StepExecution {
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
  const conversation: SessionStepRuntime = new SessionStepRuntime({
    db, conversations, rows, sender, watcher, taskRepo: deps.taskRepo, workspace: new StepWorkspace(deps), stopMs: timing.stopMs,
    guard: new ReadOnlyGuard({ db, rows, git: deps.git, serverRepo: deps.serverRepo, warn }),
  });
  const runtime = new KindStepRuntime({
    db, partners: { agent: conversation, evaluate: conversation, threads: unavailableStepPartner }, worktree: conversation,
  });
  const runner: StepRunner = new StepRunner(db, runtime, deps.changed);
  const store = new SqliteStepsRunStore(db);
  return {
    runner,
    recover: () => recoverRuns(runner, store.recoverable(), warn),
    close: () => {
      runner.close();
      watcher.close();
      sender.close();
    },
  };
}
