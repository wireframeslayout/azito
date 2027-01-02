import type { SqliteDatabase } from '../../../shared/db/Database';
import { createHash } from 'crypto';
import type { BatchCandidate, WorkflowRunPreview, WorkflowRunProgress, WorkflowRunRequest, WorkflowRunStart } from '@azito/contract';
import { batchProgress, type BatchProgressDeps } from '../batch/batchProgress';
import type { RunRef, RunSummary } from '../../runs/Run';
import { assertNotOwnedByBatch, RunEngineUnsupportedError } from '../../runs/runEngine';
import type { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import type { ResourceGuard } from '../../servers/resources/ResourceGuard';
import type { ServerConfig } from '../../servers/Server';
import { ResourceExhaustedError } from '../../servers/resources/ResourceGuard';
import type { ITaskRepository, ThreadTask } from '../../tasks/Task';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { ThreadError, type Thread } from '../../threads/Thread';
import type { ThreadGate } from '../../threads/ThreadGate';
import { canonicalJson, hashRunSnapshot } from '../snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { runProgressView } from '../steps/runProgressView';
import type { SqliteRunStepRepository } from '../steps/SqliteRunStepRepository';
import type { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import type { StepRunner } from '../steps/StepRunner';
import type { AnnounceRun } from './announceRun';
import { batchCandidates, type BatchCandidateDeps } from './batchCandidates';
import { describeRun } from './describeRun';
import { targetView } from './previewView';
import { preparedProblems, readPrepared, type PreparedRun } from './preparedProblems';
import { pushNotices } from './pushNotices';
import { problem, type StartProblem } from './problems';
import { resolveBatch } from './resolveBatch';
import { resumeBatch, type ResumedBatch, type ResumeBatchDeps } from './resumeBatch';
import { serverProblem, type RunTargetDeps } from './resolveRunTarget';
import type { SnapshotSourceDeps } from './snapshotSources';
import type { GitProviderService } from '../../git/providers/GitProviderService';
import { startBasis } from './startBasis';
import { threadProblems } from './threadProblems';
import { WithdrawnStarts } from './withdrawnStarts';
import { isRunNothingMerged } from '../../../shared/db/nothingMerged';
import { isRunStoppedByPerson } from '../../../shared/db/stoppedByPerson';

export interface WorkflowRunStarterDeps extends Omit<RunTargetDeps, 'runs'>, SnapshotSourceDeps {
  threads: Pick<SqliteThreadRepository, 'find'> & BatchCandidateDeps['threads'];
  db: SqliteDatabase;
  /** Folders being removed. */
  folders: { assertStays(serverName: string, folder: string): void };
  tasks: Pick<ITaskRepository, 'findThreadTask'>;
  items: ResumeBatchDeps['items'] & BatchProgressDeps['items'];
  runs: SqliteRunRepository;
  store: Pick<SqliteStepsRunStore, 'isActive' | 'snapshot' | 'questions'>;
  rows: Pick<SqliteRunStepRepository, 'listWaiting' | 'stopPending'>;
  runner: Pick<StepRunner, 'kickoff' | 'stopAndSettle' | 'unstopped' | 'isStopping'>;
  gate: Pick<ThreadGate, 'withActive' | 'withThreadLock' | 'assertProjectOpen'>;
  resourceGuard: Pick<ResourceGuard, 'check'>;
  /** Whether a Unit execution of the task is under way, which its run may not say yet. */
  isExecuting(taskId: number): boolean;
  announce: AnnounceRun;
  /** Whether the hub can open the PR of a run, which the preview says. */
  gitProvider: Pick<GitProviderService, 'hasCredential'>;
}

export class WorkflowRunError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly preview?: WorkflowRunPreview) {
    super(message);
    this.name = 'WorkflowRunError';
  }
}

interface Built {
  preview: WorkflowRunPreview;
  /** Null when it cannot be started. */
  startable: { snapshot: WorkflowRunSnapshot; serverName: string } | null;
}

/** Problems of the thread or of the workflow itself, which a start answers as such and not as a changed preview. */
const OWN_PROBLEMS: ReadonlyMap<string, number> = new Map([
  ['thread_archived', 409], ['project_required', 400], ['run_active', 409], ['steps_still_running', 409], ['owned_by_batch', 409],
  ['workflow_not_standalone', 409],
]);

function refuse({ code, message }: StartProblem): never {
  throw new WorkflowRunError(OWN_PROBLEMS.get(code) ?? 409, code, message);
}

function refuseOwnProblems(problems: WorkflowRunPreview['problems']): void {
  const found = problems.find(({ code }) => OWN_PROBLEMS.has(code));
  if (found) refuse(found);
}

const requestHash = (asked: object): string => createHash('sha256').update(canonicalJson(asked)).digest('hex');

const itemIds = (snapshot: WorkflowRunSnapshot): number[] => snapshot.batch?.items.map((item) => item.threadId) ?? [];

/** The batch of the definition, with what is made of each item's work from before. */
function resumedView(batch: NonNullable<WorkflowRunPreview['batch']>, { views, previous }: ResumedBatch): WorkflowRunPreview['batch'] {
  return { ...batch, items: batch.items.map((item) => ({ ...item, resume: views.get(item.threadId) ?? null })), previous };
}

/** Starts, stops and reads the workflow runs of threads. */
export class WorkflowRunStarter {
  private readonly withdrawn = new WithdrawnStarts();

  constructor(private readonly deps: WorkflowRunStarterDeps) {}

  async preview(threadId: number, request: WorkflowRunRequest): Promise<WorkflowRunPreview> {
    return (await this.build(this.require(threadId), request)).preview;
  }

  candidates(threadId: number): BatchCandidate[] {
    return batchCandidates(this.require(threadId).thread, this.deps);
  }

  async start(threadId: number, body: WorkflowRunStart): Promise<RunSummary> {
    const { fingerprint, requestId, ...request } = body;
    const hash = requestHash({ threadId, fingerprint, ...request });
    return this.once(threadId, requestId, hash, async () => {
      assertNotOwnedByBatch(threadId, this.deps.runs.batchOwner(threadId));
      const { preview, startable } = await this.build(this.require(threadId), request);
      refuseOwnProblems(preview.problems);
      if (!startable || preview.fingerprint !== fingerprint) {
        throw new WorkflowRunError(409, 'workflow_changed', 'What would run is not what was shown', preview);
      }

      const { snapshot, serverName } = startable;
      await this.assertResources(this.deps.serverRepo.findByName(serverName)!);
      const basis = startBasis(threadId, serverName, itemIds(snapshot), this.deps);
      // Looked at again: the worktree to go on in may have moved while the resources were measured.
      const now = await this.build(this.require(threadId), request);
      if (now.preview.fingerprint !== fingerprint) {
        throw new WorkflowRunError(409, 'workflow_changed', 'What would run is not what was shown', now.preview);
      }
      return this.launch(threadId, { snapshot, fingerprint, serverName, requestId, defaultProfile: request.defaultProfile }, hash, basis);
    });
  }

  /**
   * Starts a run from a snapshot made before. No definition is read and the snapshot is not made again; what may have
   * changed since (the thread, the server, the folder, the worktree) is looked at. Takes the thread family's lock: a
   * caller that holds it already waits for ever. `beforeCreate` is asked in the lock, with nothing waited for between
   * its answer and the writing of the run: with a problem, no run is made.
   */
  async startFromSnapshot(threadId: number, prepared: PreparedRun, beforeCreate?: () => StartProblem | null): Promise<RunSummary> {
    const { fingerprint, serverName, requestId } = prepared;
    const read = readPrepared(prepared);
    if ('problem' in read) refuse(read.problem);
    const { snapshot } = read;
    const hash = requestHash({ threadId, fingerprint, serverName });
    return this.once(threadId, requestId, hash, async () => {
      const basis = startBasis(threadId, serverName, itemIds(snapshot), this.deps);
      const server = this.deps.serverRepo.findByName(serverName);
      const refused = serverProblem(serverName, server);
      if (refused) refuse(refused);
      await this.assertResources(server!);
      const { thread, task } = this.require(threadId);
      const [found] = threadProblems(thread, this.deps, requestId);
      if (found) refuse(found);
      const [changed] = await preparedProblems(task, { ...prepared, snapshot }, this.deps);
      if (changed) refuse(changed);
      return this.launch(threadId, { ...prepared, snapshot, defaultProfile: null }, hash, basis, beforeCreate);
    });
  }

  /** One run for one request ID, however often and by whichever door it is asked. */
  private once(threadId: number, requestId: string, hash: string, start: () => Promise<RunSummary>): Promise<RunSummary> {
    return this.deps.gate.withActive(threadId, async () => {
      const before = this.deps.runs.findByStartRequest(requestId);
      if (before) {
        if (before.taskId !== threadId || before.hash !== hash) {
          throw new WorkflowRunError(409, 'id_reused', 'This request ID already started another run');
        }
        return this.summary(before);
      }
      if (this.withdrawn.has(threadId, requestId)) {
        throw new WorkflowRunError(409, 'start_withdrawn', 'This start was withdrawn');
      }
      return start();
    });
  }

  private async assertResources(server: ServerConfig): Promise<void> {
    const resources = await this.deps.resourceGuard.check(server);
    if (!resources.ok) throw new ResourceExhaustedError(server.name, resources);
  }

  /**
   * Writes the run down and sets it going. Called inside `once`, after everything has been looked at, with what that
   * rested on (`startBasis`).
   */
  private async launch(
    threadId: number,
    { snapshot, fingerprint, serverName, requestId, defaultProfile }: Omit<PreparedRun, 'projectId'> & { defaultProfile: string | null },
    hash: string, basis: string,
    beforeCreate?: () => StartProblem | null,
  ): Promise<RunSummary> {
    // The last thing waited for: the trust of the folder is the one thing `startBasis` cannot read again.
    const refusal = await this.deps.folderRefusal(this.require(threadId).thread.projectId!, serverName);
    if (refusal) refuse({ stepId: null, ...refusal });
    if (startBasis(threadId, serverName, itemIds(snapshot), this.deps) !== basis) {
      refuse(problem('settings_changed', 'The settings the run was checked against have changed'));
    }
    // Looked at where the run is written down: the deletion of its project does not wait for a thread without a run.
    this.deps.gate.assertProjectOpen(this.require(threadId).thread.projectId);
    // A batch takes a sub-thread without its lock: looked at again here, where nothing is awaited before the write.
    assertNotOwnedByBatch(threadId, this.deps.runs.batchOwner(threadId, requestId));
    const { continues, branches, server, task } = snapshot.target;
    // A folder of a finished run may be cleared away while the start is being checked, which holds no lock of the thread.
    if (continues && this.deps.runs.lastWorktree(threadId)?.path !== continues.path) {
      refuse(problem('worktree_missing', `${continues.path} is not a worktree of this repository any more`, continues.path));
    }
    // A run is not begun in a folder that is being removed.
    for (const folder of [task.workingDirectory || server.workingDirectory, continues?.path]) {
      if (folder) this.deps.folders.assertStays(serverName, folder);
    }
    const calledOff = beforeCreate?.();
    if (calledOff) refuse(calledOff);
    const run = this.deps.runs.startSteps(threadId, {
      serverName,
      baseBranch: branches.base!,
      worktree: continues ?? null,
      defaultProfile,
      request: { id: requestId, hash },
      snapshot: { content: JSON.stringify(snapshot), fingerprint },
    });
    try {
      await this.deps.runner.kickoff(run);
    } catch (err) {
      // A run with no step asked for must not stay at work.
      await this.deps.runner.stopAndSettle(run);
      throw err;
    }
    this.deps.announce(threadId, 'running');
    return this.summary(run);
  }

  /**
   * Gives up a start the sender has had no answer to: the run it made, or none, and then it makes none when it comes.
   * Waits in the thread's lock, so that a start under way has ended.
   */
  async withdraw(threadId: number, requestId: string): Promise<{ run: RunSummary | null }> {
    this.require(threadId);
    return this.deps.gate.withThreadLock(threadId, () => {
      const made = this.deps.runs.findByStartRequest(requestId);
      if (made?.taskId === threadId) return { run: this.summary(made) };
      this.withdrawn.add(threadId, requestId);
      return { run: null };
    });
  }

  progress(threadId: number, runId: number): WorkflowRunProgress {
    this.require(threadId);
    const run = this.requireStepsRun(threadId, runId);
    const summary = this.summary(run);
    const snapshot = this.deps.store.snapshot(run);
    const rows = this.deps.rows.listWaiting([runId]);
    const active = this.deps.store.isActive(run);
    const stopping = this.deps.runner.isStopping(run);
    return {
      runId,
      number: summary.number,
      status: summary.status,
      stoppedByPerson: isRunStoppedByPerson(summary.status, rows),
      nothingMerged: isRunNothingMerged(summary.status, rows),
      active,
      stopping,
      unstopped: !stopping && this.deps.rows.stopPending(runId).length > 0,
      held: snapshot === null,
      workflowName: snapshot?.workflow.name ?? null,
      workflowLabel: snapshot?.workflow.label ?? null,
      request: snapshot?.target.task.description ?? null,
      defaultProfile: this.deps.runs.startProfile(run),
      worktreePath: summary.worktreePath,
      branch: summary.worktreeBranch,
      prUrl: summary.prUrl,
      startedAt: summary.startedAt,
      endedAt: summary.endedAt,
      steps: snapshot ? this.stepsProgress(runProgressView(snapshot.steps, rows, this.deps.store.questions(run), active), rows, snapshot, { active, stopping }) : [],
    };
  }

  /** The `threads` steps also say where each sub-thread of their latest try stands. */
  private stepsProgress(
    steps: WorkflowRunProgress['steps'], rows: ReadonlyArray<{ id: number; stepId: string }>, snapshot: WorkflowRunSnapshot,
    standing: { active: boolean; stopping: boolean },
  ): WorkflowRunProgress['steps'] {
    return steps.map((step) => {
      if (step.kind !== 'threads') return step;
      const latest = rows.filter((row) => row.stepId === step.id).map((row) => row.id);
      return { ...step, items: latest.length === 0 ? [] : batchProgress({ rowId: Math.max(...latest), batch: snapshot.batch!, ...standing }, this.deps) };
    });
  }

  async stop(threadId: number, runId: number): Promise<void> {
    this.require(threadId);
    const run = this.requireStepsRun(threadId, runId);
    try {
      const left = await this.deps.runner.stopAndSettle(run);
      if (left.length > 0) throw new WorkflowRunError(409, 'steps_still_running', `Not all of the run has stopped: ${left.join('; ')}`);
      if (this.deps.store.isActive(run)) throw new WorkflowRunError(503, 'hub_stopping', 'The hub is stopping: the run was not stopped');
    } finally {
      // Other screens show that it is being stopped until they are told. Failing to tell them does not take the place
      // of what the stop came to.
      try {
        this.deps.announce(threadId, null);
      } catch (err) {
        console.warn(`[steps] the screens were not told of the stop of run ${runId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  private require(threadId: number): { thread: Thread; task: ThreadTask } {
    const thread = this.deps.threads.find(threadId);
    const task = this.deps.tasks.findThreadTask(threadId);
    if (!thread || !task) throw new ThreadError('thread_not_found', `Thread ${threadId} does not exist`);
    return { thread, task };
  }

  private requireStepsRun(threadId: number, runId: number): RunRef {
    const run = { taskId: threadId, runId };
    const engine = this.deps.runs.engineOf(run);
    if (engine === null) throw new WorkflowRunError(404, 'run_not_found', `Thread ${threadId} has no run ${runId}`);
    if (engine !== 'steps') throw new RunEngineUnsupportedError(threadId, engine);
    return run;
  }

  private summary(run: RunRef): RunSummary {
    return this.deps.runs.list(run.taskId).find((listed) => listed.id === run.runId)!;
  }

  private async build({ thread, task }: { thread: Thread; task: ThreadTask }, request: WorkflowRunRequest): Promise<Built> {
    const { items, maxParallel } = request;
    const askedItems = items === undefined && maxParallel === undefined
      ? undefined
      : (serverName: string | null) => resolveBatch(thread, items ?? [], serverName, this.deps);
    const described = await describeRun(task, request, this.deps, askedItems);
    const { target } = described;
    const placed = described.placeProblems.length === 0;
    const resumed = described.batch
      ? await resumeBatch({ parentId: thread.id, asked: items ?? [], target, snapshot: described.snapshot, usable: placed }, this.deps)
      : null;
    const snapshot = resumed ? resumed.snapshot : described.snapshot;
    const problems = [...threadProblems(thread, this.deps), ...described.placeProblems];
    // A folder that was refused is not looked into.
    const notices = snapshot && placed ? await pushNotices(snapshot, this.deps) : [];
    // Without both there is no fingerprint: what would run is not yet what was asked for.
    if (request.workspace === undefined) problems.push(problem('workspace_required', 'Choose whether to go on in the worktree of the run before'));
    if (request.request === undefined) problems.push(problem('request_required', 'Write what the run is to do'));
    problems.push(...described.contentProblems, ...(resumed?.problems ?? []));

    const startable = problems.length === 0 && snapshot && target.server.name !== null
      ? { snapshot, serverName: target.server.name }
      : null;
    return {
      startable,
      preview: {
        fingerprint: startable ? hashRunSnapshot(startable.snapshot) : null,
        workflow: described.workflow,
        steps: described.steps,
        pushes: described.pushes,
        ...(described.batch && { batch: resumedView(described.batch, resumed!) }),
        target: targetView(
          target, described.uncommittedFiles, task.skipPr,
          target.continues !== undefined && this.deps.runs.hasPullRequest(thread.id, target.continues.branch),
        ),
        previousWorktree: this.deps.runs.lastWorktree(thread.id),
        externalText: target.task.external ?? null,
        problems,
        notices,
      },
    };
  }
}
