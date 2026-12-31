import { createHash } from 'crypto';
import type { WorkflowRunPreview, WorkflowRunProgress, WorkflowRunRequest, WorkflowRunStart } from '@azito/contract';
import type { RunRef, RunSummary } from '../../runs/Run';
import { RunEngineUnsupportedError } from '../../runs/runEngine';
import type { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { resolveInputPolicy } from '../../projects/ProjectServer';
import type { ResourceGuard } from '../../servers/resources/ResourceGuard';
import { ResourceExhaustedError } from '../../servers/resources/ResourceGuard';
import type { ITaskRepository, ThreadTask } from '../../tasks/Task';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { ThreadError, type Thread } from '../../threads/Thread';
import type { ThreadGate } from '../../threads/ThreadGate';
import { buildRunSnapshot } from '../snapshot/buildRunSnapshot';
import { canonicalJson, hashRunSnapshot } from '../snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { runProgressView } from '../steps/runProgressView';
import { unsupportedStep } from '../steps/runtime/unsupportedStep';
import type { SqliteRunStepRepository } from '../steps/SqliteRunStepRepository';
import type { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import { stepKindOf } from '../steps/stepKinds';
import type { StepRunner } from '../steps/StepRunner';
import type { AnnounceRun } from './announceRun';
import { stepViews, targetView } from './previewView';
import { conversationsNamed, problem, type StartProblem } from './problems';
import { resolveRunTarget, type RunTargetDeps } from './resolveRunTarget';
import { snapshotSources, type SnapshotSourceDeps } from './snapshotSources';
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

/** Problems of the thread itself, which a start answers as such and not as a changed preview. */
const THREAD_PROBLEMS: ReadonlyMap<string, number> = new Map([['thread_archived', 409], ['project_required', 400], ['run_active', 409], ['steps_still_running', 409]]);

/** Starts, stops and reads the workflow runs of threads. */
export class WorkflowRunStarter {
  private readonly withdrawn = new WithdrawnStarts();

  constructor(private readonly deps: WorkflowRunStarterDeps) {}

  async preview(threadId: number, request: WorkflowRunRequest): Promise<WorkflowRunPreview> {
    return (await this.build(this.require(threadId), request)).preview;
  }

  async start(threadId: number, body: WorkflowRunStart): Promise<RunSummary> {
    const { fingerprint, requestId, ...request } = body;
    const hash = createHash('sha256').update(canonicalJson({ threadId, fingerprint, ...request })).digest('hex');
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

      const { preview, startable } = await this.build(this.require(threadId), request);
      const ofThread = preview.problems.find((found) => THREAD_PROBLEMS.has(found.code));
      if (ofThread) throw new WorkflowRunError(THREAD_PROBLEMS.get(ofThread.code)!, ofThread.code, ofThread.message);
      if (!startable || preview.fingerprint !== fingerprint) {
        throw new WorkflowRunError(409, 'workflow_changed', 'What would run is not what was shown', preview);
      }

      const { snapshot, serverName } = startable;
      const server = this.deps.serverRepo.findByName(serverName)!;
      const resources = await this.deps.resourceGuard.check(server);
      if (!resources.ok) throw new ResourceExhaustedError(server.name, resources);
      // Looked at again: the worktree to go on in may have moved while the resources were measured.
      const now = await this.build(this.require(threadId), request);
      if (now.preview.fingerprint !== fingerprint) {
        throw new WorkflowRunError(409, 'workflow_changed', 'What would run is not what was shown', now.preview);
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
    });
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

  private threadProblems(thread: Thread): StartProblem[] {
    const problems: StartProblem[] = [];
    const parent = thread.parentId === null ? null : this.deps.threads.find(thread.parentId);
    if (thread.archivedAt !== null || (parent && parent.archivedAt !== null)) {
      problems.push(problem('thread_archived', 'The thread is archived: restore it first'));
    }
    if (thread.projectId === null) problems.push(problem('project_required', 'A workflow needs a thread of a project'));
    const latest = this.deps.runs.latest(thread.id);
    if (this.deps.isExecuting(thread.id) || latest?.working === 1 || (latest?.engine === 'steps' && latest.status === 'open')) {
      problems.push(problem('run_active', 'A run of this thread is at work or waits: stop it or wait for it to end'));
    }
    // Also after a restart of the hub: a run that was stopped may still have a partner at work in its folder.
    const left = this.deps.runner.unstopped(thread.id);
    if (left.length > 0) problems.push(problem('steps_still_running', `Not known to have stopped: ${left.join('; ')}. Stop that run again`, conversationsNamed(left)));
    return problems;
  }

  private async build({ thread, task }: { thread: Thread; task: ThreadTask }, request: WorkflowRunRequest): Promise<Built> {
    const sources = snapshotSources(this.deps);
    const resolved = await resolveRunTarget(task, request, this.deps);
    const { target } = resolved;
    const result = buildRunSnapshot(
      { workflowName: request.workflow, projectId: task.projectId, defaultProfile: request.defaultProfile, target }, sources,
    );
    const problems = [...this.threadProblems(thread), ...resolved.problems];
    // Without both there is no fingerprint: what would run is not yet what was asked for.
    if (request.workspace === undefined) problems.push(problem('workspace_required', 'Choose whether to go on in the worktree of the run before'));
    if (request.request === undefined) problems.push(problem('request_required', 'Write what the run is to do'));
    if (task.inputTrust === 'untrusted' && task.projectId !== null && target.server.name !== null
      && resolveInputPolicy(this.deps.projectServerRepo.find(task.projectId, target.server.name)) === 'deny') {
      problems.push(problem('input_policy_deny', 'This server does not take text written by someone outside', target.server.name));
    }
    if (result.ok) problems.push(...unsupportedProblems(result.snapshot, task.id, problems));
    else problems.push(...result.problems.map(({ stepId, code, name, message }) => ({ stepId, code, message, detail: name })));

    const lookup = sources.workflow(request.workflow, task.projectId);
    const loaded = lookup.kind === 'found' ? lookup.loaded : null;
    const startable = problems.length === 0 && result.ok && target.server.name !== null
      ? { snapshot: result.snapshot, serverName: target.server.name }
      : null;
    return {
      startable,
      preview: {
        fingerprint: startable ? hashRunSnapshot(startable.snapshot) : null,
        workflow: loaded ? { name: loaded.workflow.name, label: loaded.workflow.label, layer: loaded.layer } : null,
        steps: loaded ? stepViews(loaded, request.defaultProfile, sources) : [],
        target: targetView(target, resolved.uncommittedFiles),
        previousWorktree: this.deps.runs.lastWorktree(thread.id),
        externalText: target.task.external ?? null,
        problems,
      },
    };
  }
}

/** What the steps could not be carried out for, found by making what each partner would be given. */
function unsupportedProblems(snapshot: WorkflowRunSnapshot, taskId: number, known: readonly StartProblem[]): StartProblem[] {
  // The server has been spoken of as a whole already.
  const serverRefused = known.some((found) => found.code === 'server_unsupported' || found.code === 'isolated_server');
  const found = new Map<string, StartProblem>();
  for (const step of snapshot.steps) {
    const kind = stepKindOf(step)!;
    kind.partners(step).forEach((profile, lane) => {
      const unsupported = unsupportedStep(kind.buildStart({
        snapshot, step, taskId, row: { id: 0, runId: 0, attempt: 1, lane, profile }, comment: null, previous: [], retry: [],
      }));
      if (!unsupported || (serverRefused && unsupported.code === 'server_unsupported')) return;
      found.set(`${step.id}\0${unsupported.message}`, problem(unsupported.code, unsupported.message, unsupported.detail, step.id));
    });
  }
  return [...found.values()];
}
