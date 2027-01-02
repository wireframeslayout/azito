import type { SqliteDatabase } from '../shared/db/Database';
import type { GitDiffService } from '../modules/git/GitDiffService';
import type { RunRef } from '../modules/runs/Run';
import type { ITaskRepository } from '../modules/tasks/Task';
import type { TaskStatus } from '../modules/tasks/TaskStatus';
import type { StepToolServices } from '../modules/mcp/stepTools';
import type { Sessions } from '../modules/sessions/createSessions';
import type { StepReports } from '../modules/workflows/steps/runtime/StepReports';
import { GitProviderHttpError } from '../modules/git/providers/types';
import { PushCheck, type PushCheckDeps } from '../modules/workflows/steps/runtime/PushCheck';
import { ReadOnlyGuard } from '../modules/workflows/steps/runtime/ReadOnlyGuard';
import { SessionStepRuntime } from '../modules/workflows/steps/runtime/SessionStepRuntime';
import { SqliteStepSessionRepository } from '../modules/workflows/steps/runtime/SqliteStepSessionRepository';
import { StepEndWatcher } from '../modules/workflows/steps/runtime/StepEndWatcher';
import { StepSender } from '../modules/workflows/steps/runtime/StepSender';
import { StepWorkspace, type StepWorkspaceDeps } from '../modules/workflows/steps/runtime/StepWorkspace';
import { runGit } from '../modules/git/runGit';
import { recordPullRequest } from '../modules/workflows/steps/recordPullRequest';
import { recoverRuns } from '../modules/workflows/steps/recovery/recoverRuns';
import { SqliteStepsRunStore } from '../modules/workflows/steps/SqliteStepsRunStore';
import { StepRunner } from '../modules/workflows/steps/StepRunner';
import type { StepEnd } from '../modules/workflows/steps/StepRuntime';
import { KindStepRuntime } from '../modules/workflows/steps/KindStepRuntime';
import type { BatchAnswers } from '../modules/held-answers/sources/runItemSource';
import type { ThreadGate } from '../modules/threads/ThreadGate';
import { BatchCoordinator, type BatchTiming } from '../modules/workflows/batch/BatchCoordinator';
import { batchPartner } from '../modules/workflows/batch/batchPartner';
import { createBatchWorkspace } from '../modules/workflows/batch/batchWorkspace';
import { ParentHeadTrail } from '../modules/workflows/batch/parentHeadTrail';
import { decideItem } from '../modules/workflows/batch/decideItem';
import type { MergePort } from '../modules/workflows/batch/MergePort';
import { WaitingBatchItems } from '../modules/workflows/batch/waitingBatchItems';
import type { WorkflowRunStarter } from '../modules/workflows/start/WorkflowRunStarter';
import { stepConversations } from './stepConversations';

type PushCheckPullRequests = Pick<PushCheckDeps, 'projectRepo' | 'gitProvider'>;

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

/** What carrying out a batch of sub-threads needs beyond the steps. */
export interface BatchExecutionDeps {
  /** How a sub-thread's work is taken into the parent's branch (`BatchMerge`). */
  merge: MergePort;
  gate: ThreadGate;
  /** Made after this, from the runner made here. */
  starter: () => Pick<WorkflowRunStarter, 'startFromSnapshot'>;
  timing: BatchTiming;
}

export interface StepExecutionDeps extends Omit<StepWorkspaceDeps, 'taskRepo'> {
  db: SqliteDatabase;
  taskRepo: ITaskRepository;
  sessions: Pick<Sessions, 'service' | 'events'>;
  timing: StepExecutionTiming;
  /** How the worktree of a read-only step is read before and after it. */
  git: Pick<GitDiffService, 'getTreeState' | 'getTreeChanges' | 'getHeadMark' | 'getTrackedSince'>;
  /** Told when what waits for a person may be different, and of a run's status when it moved. */
  changed: (run: RunRef, moved: TaskStatus | null) => void;
  batch: BatchExecutionDeps;
  /** Where the pull request of a run that has pushed is looked up, and opened where the run's push step has none. */
  pullRequests: PushCheckPullRequests;
  /** Only for tests: how long the repository is waited for. */
  pushTiming?: Pick<PushCheckDeps, 'retryDelaysMs' | 'requestMs'>;
}

export interface StepExecution {
  runner: StepRunner;
  /** What answers about a batch's items. */
  batch: BatchAnswers;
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
  const workspace = new StepWorkspace(deps);
  const store = new SqliteStepsRunStore(db);
  const conversation: SessionStepRuntime = new SessionStepRuntime({
    db, conversations, rows, sender, watcher, taskRepo: deps.taskRepo, workspace, stopMs: timing.stopMs,
    guard: new ReadOnlyGuard({ db, rows, git: deps.git, serverRepo: deps.serverRepo, warn }),
    push: new PushCheck({
      db, workspace, warn, store, taskRepo: deps.taskRepo, serverRepo: deps.serverRepo, transportFactory: deps.transportFactory,
      ...deps.pullRequests, ...deps.pushTiming,
    }),
  });
  const batchWorkspace = createBatchWorkspace(workspace, deps.serverRepo, deps.transportFactory, deps.worktreeServiceFactory);
  const coordinator: BatchCoordinator = new BatchCoordinator({
    db,
    gate: deps.batch.gate,
    workspace: batchWorkspace,
    merge: deps.batch.merge,
    runner: () => runner,
    starter: deps.batch.starter,
    changed: (run) => deps.changed(run, null),
    warn,
    timing: deps.batch.timing,
  });
  const headOf = async (serverName: string, path: string): Promise<string> => {
    const transport = deps.transportFactory.getTransport(deps.serverRepo.findByName(serverName)!);
    const found = await runGit(transport, path, ['rev-parse', 'HEAD']);
    if (found.exitCode !== 0) throw new Error('HEAD cannot be read');
    return found.stdout.trim();
  };
  const runtime = new KindStepRuntime({
    db,
    partners: { agent: conversation, evaluate: conversation, threads: batchPartner(coordinator) },
    worktree: conversation,
    trail: new ParentHeadTrail({ state: coordinator.state, workspace: batchWorkspace, warn }),
  });
  const runner: StepRunner = new StepRunner(db, runtime, (run, moved) => {
    deps.changed(run, moved);
    coordinator.runChanged(run);
    if (moved === 'review' || moved === 'failed') {
      // Nothing waits for it: the provider may be slow, and the run is over whatever it answers.
      recordPullRequest(db, run, { ...deps.pullRequests, headOf })
        .then((written) => { if (written) deps.changed(run, null); })
        // Only the status: what the provider answered may hold what is not to be logged.
        .catch((err: unknown) => warn(`[steps] the pull request of run ${run.runId} could not be looked up: ${err instanceof GitProviderHttpError ? err.status : 'no answer'}`));
    }
  });
  const waiting = new WaitingBatchItems(db);
  return {
    runner,
    batch: {
      decide: (itemId, input) => decideItem({ waiting, coordinator, runner }, itemId, input),
      retryPlace: (item) => coordinator.retryPlace(item),
    },
    recover: () => recoverRuns(runner, store.recoverable(), warn),
    close: () => {
      coordinator.close();
      runner.close();
      watcher.close();
      sender.close();
    },
  };
}
