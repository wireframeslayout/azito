import { createHash } from 'crypto';
import type { WorkflowRunPreview, WorkflowRunProgress, WorkflowRunRequest, WorkflowRunStart } from '@azito/contract';
import type { RunRef, RunSummary } from '../../runs/Run';
import { RunEngineUnsupportedError } from '../../runs/runEngine';
import type { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import type { ResourceGuard } from '../../servers/resources/ResourceGuard';
import type { ServerConfig } from '../../servers/Server';
import { ResourceExhaustedError } from '../../servers/resources/ResourceGuard';
import type { ITaskRepository, ThreadTask } from '../../tasks/Task';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { ThreadError, type Thread } from '../../threads/Thread';
import type { ThreadGate } from '../../threads/ThreadGate';
import { buildRunSnapshot } from '../snapshot/buildRunSnapshot';
import { canonicalJson, hashRunSnapshot } from '../snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { BATCH_NOT_AVAILABLE } from '../steps/stepKinds';
import type { LoadedWorkflow } from '../WorkflowLoader';
import { runProgressView } from '../steps/runProgressView';
import type { SqliteRunStepRepository } from '../steps/SqliteRunStepRepository';
import type { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import type { StepRunner } from '../steps/StepRunner';
import type { AnnounceRun } from './announceRun';
import { batchView, stepViews, targetView } from './previewView';
import { preparedProblems, readPrepared, type PreparedRun } from './preparedProblems';
import { problem, type StartProblem } from './problems';
import { resolveBatch } from './resolveBatch';
import { inputPolicyProblem, resolveRunTarget, serverProblem, type RunTargetDeps } from './resolveRunTarget';
import { snapshotSources, type SnapshotSourceDeps } from './snapshotSources';
import { startBasis } from './startBasis';
import { threadProblems } from './threadProblems';
import { unavailableProblem, unsupportedProblems } from './unsupportedProblems';
import { WithdrawnStarts } from './withdrawnStarts';

export interface WorkflowRunStarterDeps extends Omit<RunTargetDeps, 'runs'>, SnapshotSourceDeps {
  threads: Pick<SqliteThreadRepository, 'find'>;
  tasks: Pick<ITaskRepository, 'findThreadTask'>;
  runs: SqliteRunRepository;
  store: Pick<SqliteStepsRunStore, 'isActive' | 'snapshot' | 'questions'>;
  rows: Pick<SqliteRunStepRepository, 'listWaiting' | 'stopPending'>;
  runner: Pick<StepRunner, 'kickoff' | 'stopAndSettle' | 'unstopped' | 'isStopping'>;
  gate: Pick<ThreadGate, 'withActive' | 'withThreadLock' | 'assertProjectOpen'>;
  resourceGuard: Pick<ResourceGuard, 'check'>;
  /** Whether a Unit execution of the task is under way, which its run may not say yet. */
  isExecuting(taskId: number): boolean;
  announce: AnnounceRun;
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
  ['thread_archived', 409], ['project_required', 400], ['run_active', 409], ['steps_still_running', 409],
  [BATCH_NOT_AVAILABLE, 409], ['workflow_not_standalone', 409],
]);

function refuse({ code, message }: StartProblem): never {
  throw new WorkflowRunError(OWN_PROBLEMS.get(code) ?? 409, code, message);
}

function refuseOwnProblems(problems: WorkflowRunPreview['problems']): void {
  const found = problems.find(({ code }) => OWN_PROBLEMS.has(code));
  if (found) refuse(found);
}

/** Why the workflow as defined cannot be started by itself here, whatever it is asked to do. */
function definitionProblems({ workflow }: LoadedWorkflow): StartProblem[] {
  const problems: StartProblem[] = [];
  if (!workflow.standalone) {
    problems.push(problem('workflow_not_standalone', `Workflow "${workflow.name}" is run by other workflows only`, workflow.name));
  }
  const threads = workflow.steps.find((step) => step.kind === 'threads');
  if (threads) problems.push(unavailableProblem(threads.id, BATCH_NOT_AVAILABLE));
  return problems;
}

const requestHash = (asked: object): string => createHash('sha256').update(canonicalJson(asked)).digest('hex');

/** Starts, stops and reads the workflow runs of threads. */
export class WorkflowRunStarter {
  private readonly withdrawn = new WithdrawnStarts();

  constructor(private readonly deps: WorkflowRunStarterDeps) {}

  async preview(threadId: number, request: WorkflowRunRequest): Promise<WorkflowRunPreview> {
    return (await this.build(this.require(threadId), request)).preview;
  }

  async start(threadId: number, body: WorkflowRunStart): Promise<RunSummary> {
    const { fingerprint, requestId, ...request } = body;
    const hash = requestHash({ threadId, fingerprint, ...request });
    return this.once(threadId, requestId, hash, async () => {
      const { preview, startable } = await this.build(this.require(threadId), request);
      refuseOwnProblems(preview.problems);
      if (!startable || preview.fingerprint !== fingerprint) {
        throw new WorkflowRunError(409, 'workflow_changed', 'What would run is not what was shown', preview);
      }

      const { snapshot, serverName } = startable;
      await this.assertResources(this.deps.serverRepo.findByName(serverName)!);
      const basis = startBasis(threadId, serverName, this.deps);
      // Looked at again: the worktree to go on in may have moved while the resources were measured.
      const now = await this.build(this.require(threadId), request);
      if (now.preview.fingerprint !== fingerprint) {
        throw new WorkflowRunError(409, 'workflow_changed', 'What would run is not what was shown', now.preview);
      }
      return this.launch(threadId, { snapshot, fingerprint, serverName, requestId }, hash, basis);
    });
  }

  /**
   * Starts a run from a snapshot made before. No definition is read and the snapshot is not made again; what may have
   * changed since (the thread, the server, the folder, the worktree) is looked at. Takes the thread family's lock: a
   * caller that holds it already waits for ever.
   */
  async startFromSnapshot(threadId: number, prepared: PreparedRun): Promise<RunSummary> {
    const { fingerprint, serverName, requestId } = prepared;
    const read = readPrepared(prepared);
    if ('problem' in read) refuse(read.problem);
    const { snapshot } = read;
    const hash = requestHash({ threadId, fingerprint, serverName });
    return this.once(threadId, requestId, hash, async () => {
      const basis = startBasis(threadId, serverName, this.deps);
      const server = this.deps.serverRepo.findByName(serverName);
      const refused = serverProblem(serverName, server);
      if (refused) refuse(refused);
      await this.assertResources(server!);
      const { thread, task } = this.require(threadId);
      const [found] = threadProblems(thread, this.deps);
      if (found) refuse(found);
      const [changed] = await preparedProblems(task, { ...prepared, snapshot }, this.deps);
      if (changed) refuse(changed);
      return this.launch(threadId, { ...prepared, snapshot }, hash, basis);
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
    threadId: number, { snapshot, fingerprint, serverName, requestId }: Omit<PreparedRun, 'projectId'>, hash: string, basis: string,
  ): Promise<RunSummary> {
    // The last thing waited for: the trust of the folder is the one thing `startBasis` cannot read again.
    const refusal = await this.deps.folderRefusal(this.require(threadId).thread.projectId!, serverName);
    if (refusal) refuse({ stepId: null, ...refusal });
    if (startBasis(threadId, serverName, this.deps) !== basis) {
      refuse(problem('settings_changed', 'The settings the run was checked against have changed'));
    }
    // Looked at where the run is written down: the deletion of its project does not wait for a thread without a run.
    this.deps.gate.assertProjectOpen(this.require(threadId).thread.projectId);
    const { continues, branches } = snapshot.target;
    const run = this.deps.runs.startSteps(threadId, {
      serverName,
      baseBranch: branches.base!,
      worktree: continues ?? null,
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
      active,
      stopping,
      unstopped: !stopping && this.deps.rows.stopPending(runId).length > 0,
      held: snapshot === null,
      workflowLabel: snapshot?.workflow.label ?? null,
      request: snapshot?.target.task.description ?? null,
      worktreePath: summary.worktreePath,
      branch: summary.worktreeBranch,
      startedAt: summary.startedAt,
      endedAt: summary.endedAt,
      steps: snapshot ? runProgressView(snapshot.steps, rows, this.deps.store.questions(run), active) : [],
    };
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
    const sources = snapshotSources(this.deps);
    const resolved = await resolveRunTarget(task, request, this.deps);
    const { target } = resolved;
    const { items, maxParallel, workflow, defaultProfile } = request;
    const batch = items === undefined && maxParallel === undefined
      ? undefined
      : resolveBatch(thread, items ?? [], target.server.name, this.deps);
    const result = buildRunSnapshot({
      workflowName: workflow, projectId: task.projectId, defaultProfile, target,
      ...(batch && { batch: { items: batch.items, maxParallel } }),
    }, sources);
    const lookup = sources.workflow(workflow, task.projectId);
    const loaded = lookup.kind === 'found' ? lookup.loaded : null;
    const problems = [...threadProblems(thread, this.deps), ...resolved.problems, ...(batch?.problems ?? [])];
    // Without both there is no fingerprint: what would run is not yet what was asked for.
    if (request.workspace === undefined) problems.push(problem('workspace_required', 'Choose whether to go on in the worktree of the run before'));
    if (request.request === undefined) problems.push(problem('request_required', 'Write what the run is to do'));
    const policy = inputPolicyProblem(task, target.server.name, target.task.external, this.deps.projectServerRepo);
    if (policy) problems.push(policy);
    if (loaded) problems.push(...definitionProblems(loaded));
    if (result.ok) problems.push(...unsupportedProblems(result.snapshot, task.id, problems));
    else {
      // Where a batch cannot be started there is nothing to choose, and no screen that asks for it.
      const unavailable = problems.some((found) => found.code === BATCH_NOT_AVAILABLE);
      const reported = result.problems.filter(({ code }) => !(unavailable && code === 'items_required'));
      problems.push(...reported.map(({ stepId, code, name, message, threadId }) => (
        { stepId, code, message, detail: name, ...(threadId !== undefined && { threadId }) }
      )));
    }

    const startable = problems.length === 0 && result.ok && target.server.name !== null
      ? { snapshot: result.snapshot, serverName: target.server.name }
      : null;
    return {
      startable,
      preview: {
        fingerprint: startable ? hashRunSnapshot(startable.snapshot) : null,
        workflow: loaded ? { name: loaded.workflow.name, label: loaded.workflow.label, layer: loaded.layer } : null,
        steps: loaded ? stepViews(loaded, defaultProfile, sources) : [],
        ...(loaded && {
          batch: batchView(loaded, { items: batch?.items ?? [], maxParallel, defaultProfile, projectId: task.projectId }, sources),
        }),
        target: targetView(target, resolved.uncommittedFiles),
        previousWorktree: this.deps.runs.lastWorktree(thread.id),
        externalText: target.task.external ?? null,
        problems,
      },
    };
  }
}
