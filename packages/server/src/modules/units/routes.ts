import type { FastifyPluginCallback } from 'fastify';
import type { IUnitRepository, SubagentConfig, WorkerExecutionMode, WorkerRuntime } from './Unit';
import type { ITaskRepository, Task } from '../tasks/Task';
import type { TaskStatus } from '../tasks/TaskStatus';
import type { IExecutionLogRepository } from '../tasks/ExecutionLog';
import type { ExecuteTaskUseCase } from '../tasks/execution/ExecuteTaskUseCase';
import type { IProjectRepository } from '../projects/Project';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { IServerRepository } from '../servers/Server';
import type { SidekickPackageLoader } from '../sidekicks/SidekickPackageLoader';
import type { PhaseConfig, PhaseEntryConfig } from '../sidekicks/PhaseConfig';
import type { UnitTypeLoader } from '../sidekicks/UnitTypeLoader';
import { resolvePhaseSidekick } from '../sidekicks/resolvePhaseSidekick';
import { isValidModelId } from '@azito/shared';
import { HostProfileError } from '../../shared/os/hostProfile';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import { replyToExecutionGateError } from '../tasks/execution/ExecutionGate';
import { OutdatedStartError } from '../tasks/execution/OutdatedStartError';
import { TaskNotFoundError } from '../tasks/execution/TaskNotFoundError';
import { RunReplacedError } from '../../shared/runReplaced';
import { assertLegacyContinuation, assertLegacyStart, replyToRunEngineError } from '../runs/runEngine';
import { resolveTaskServerName } from '../tasks/execution/TaskExecutionEnv';
import { appendLogAndEmit, failAsyncTaskOperation } from '../tasks/execution/AppendLog';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import { ThreadError } from '../threads/Thread';
import { registerRoute } from '../../shared/http/registerRoute';

// ─── Types ───

export interface UnitsRouteOptions {
  unitRepo: IUnitRepository;
  taskRepo: ITaskRepository;
  logRepo: IExecutionLogRepository;
  executeTaskUseCase: ExecuteTaskUseCase;
  projectRepo: IProjectRepository;
  projectServerRepo: IProjectServerRepository;
  serverRepo: IServerRepository;
  sidekickLoader: SidekickPackageLoader;
  unitTypeLoader: UnitTypeLoader;
  muxDriverRegistry: MuxDriverRegistry;
}

// ─── Helpers ───

function parseSubagentConfigInput(raw: unknown, fieldName: string): SubagentConfig | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object') throw new Error(`${fieldName} must be an object`);
  const obj = raw as Record<string, unknown>;
  if (typeof obj['enabled'] !== 'boolean') throw new Error(`${fieldName}.enabled must be boolean`);
  if (typeof obj['provider'] !== 'string') throw new Error(`${fieldName}.provider must be string`);
  if (typeof obj['model'] !== 'string') throw new Error(`${fieldName}.model must be string`);
  if (obj['model'] && !isValidModelId(obj['model'] as string)) {
    throw new Error(`${fieldName}.model contains invalid characters`);
  }
  if (obj['enabled'] && (!obj['provider'] || !obj['model'])) {
    throw new Error(`${fieldName}: provider and model are required when enabled is true`);
  }
  return { enabled: obj['enabled'], provider: obj['provider'], model: obj['model'] };
}

function parsePhaseConfigInput(raw: unknown, validPhaseNames: string[]): PhaseConfig | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('phase_config must be an object');
  const obj = raw as Record<string, unknown>;
  const result: PhaseConfig = {};
  for (const [phase, entry] of Object.entries(obj)) {
    if (!validPhaseNames.includes(phase)) throw new Error(`phase_config: invalid phase "${phase}"`);
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`phase_config.${phase} must be an object`);
    }
    const e = entry as Record<string, unknown>;
    const parsedEntry: PhaseEntryConfig = {};
    if (e['sidekick'] !== undefined) {
      if (typeof e['sidekick'] !== 'string') throw new Error(`phase_config.${phase}.sidekick must be a string`);
      parsedEntry.sidekick = e['sidekick'];
    }
    if (e['enabled'] !== undefined) {
      if (typeof e['enabled'] !== 'boolean') throw new Error(`phase_config.${phase}.enabled must be a boolean`);
      parsedEntry.enabled = e['enabled'];
    }
    result[phase] = parsedEntry;
  }
  return result;
}

function parseWorkerExecutionModeInput(raw: unknown): WorkerExecutionMode | undefined {
  if (raw === undefined) return undefined;
  if (raw !== 'tmux-pipe' && raw !== 'http-signal') {
    throw new Error('worker_execution_mode must be "tmux-pipe" or "http-signal"');
  }
  return raw;
}

function parseWorkerRuntimeInput(raw: unknown): WorkerRuntime | undefined {
  if (raw === undefined) return undefined;
  if (raw !== 'tui' && raw !== 'headless' && raw !== 'api') {
    throw new Error('worker_runtime must be "tui", "headless", or "api"');
  }
  return raw;
}

// ─── Plugin ───

const unitsRoutes: FastifyPluginCallback<UnitsRouteOptions> = (fastify, opts, done) => {
  const { unitRepo, taskRepo, logRepo, executeTaskUseCase, projectRepo, projectServerRepo, serverRepo, sidekickLoader, unitTypeLoader, muxDriverRegistry } = opts;

  // ── GET /api/units ──
  registerRoute(fastify, 'GET /api/units', async () => {
    return unitRepo.findAll();
  });

  // ── POST /api/units ──
  registerRoute(fastify, 'POST /api/units', async (request, reply) => {
    const {
      name,
      unit_type,
      system_prompt,
      self_review_max_attempts,
      review_subagent,
      implement_subagent,
      phase_config,
      worker_type,
      worker_model,
      worker_extra_args,
      worker_execution_mode,
      worker_runtime,
      sleep_after_push,
    } = request.body as Record<string, unknown>;
    if (!name) {
      return reply.status(400).send({ error: 'name required' });
    }
    if (worker_model && !isValidModelId(worker_model as string)) {
      return reply.code(400).send({ error: 'Invalid worker_model format' });
    }
    try {
      const unitTypeName = (unit_type as string) ?? 'devops';
      const unitType = unitTypeLoader.get(unitTypeName);
      if (!unitType) {
        return reply.status(400).send({ error: `Unknown unit_type: "${unitTypeName}"` });
      }
      const validPhaseNames = unitType.phases.map((p) => p.name);
      const reviewSubagent = parseSubagentConfigInput(review_subagent, 'review_subagent');
      const implementSubagent = parseSubagentConfigInput(implement_subagent, 'implement_subagent');
      const phaseConfig = parsePhaseConfigInput(phase_config, validPhaseNames);
      const workerExecutionMode = parseWorkerExecutionModeInput(worker_execution_mode);
      const workerRuntimeVal = parseWorkerRuntimeInput(worker_runtime);
      const id = unitRepo.create({
        name: name as string,
        unitType: unitTypeName,
        systemPrompt: (system_prompt as string) ?? null,
        selfReviewMaxAttempts: (self_review_max_attempts as number) ?? 2,
        reviewSubagent,
        implementSubagent,
        phaseConfig,
        workerType: (worker_type as string) ?? null,
        workerModel: (worker_model as string) ?? null,
        workerExtraArgs: (worker_extra_args as string) ?? null,
        workerExecutionMode: workerExecutionMode ?? 'tmux-pipe',
        workerRuntime: workerRuntimeVal ?? 'tui',
        sleepAfterPush: !!sleep_after_push,
      });
      return { ok: true as const, id };
    } catch (err: unknown) {
      return reply.status(500).send({ error: (err as Error).message });
    }
  });

  // ── GET /api/units/:id ──
  registerRoute(
    fastify,
    'GET /api/units/:id',
    async (request, reply) => {
      const s = unitRepo.findById(parseInt(request.params.id, 10));
      if (!s) return reply.status(404).send({ error: 'Unit not found' });
      return s;
    },
  );

  // ── PUT /api/units/:id ──
  registerRoute(
    fastify,
    'PUT /api/units/:id',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const existing = unitRepo.findById(id);
      if (!existing) return reply.status(404).send({ error: 'Unit not found' });
      const {
        name,
        unit_type,
        system_prompt,
        self_review_max_attempts,
        review_subagent,
        implement_subagent,
        phase_config,
        worker_type,
        worker_model,
        worker_extra_args,
        worker_execution_mode,
        worker_runtime,
        sleep_after_push,
      } = request.body as Record<string, unknown>;
      if (worker_model && !isValidModelId(worker_model as string)) {
        return reply.code(400).send({ error: 'Invalid worker_model format' });
      }
      try {
        const unitTypeName = (unit_type as string | undefined) ?? existing.unitType;
        const unitType = unitTypeLoader.get(unitTypeName);
        if (!unitType) {
          return reply.status(400).send({ error: `Unknown unit_type: "${unitTypeName}"` });
        }
        const validPhaseNames = unitType.phases.map((p) => p.name);
        const reviewSubagent = review_subagent !== undefined
          ? parseSubagentConfigInput(review_subagent, 'review_subagent')
          : existing.reviewSubagent;
        const implementSubagent = implement_subagent !== undefined
          ? parseSubagentConfigInput(implement_subagent, 'implement_subagent')
          : existing.implementSubagent;
        const phaseConfig = phase_config !== undefined
          ? parsePhaseConfigInput(phase_config, validPhaseNames)
          : existing.phaseConfig;
        const workerExecutionMode = parseWorkerExecutionModeInput(worker_execution_mode);
        const workerRuntimeVal = parseWorkerRuntimeInput(worker_runtime);
        unitRepo.update(id, {
          name: (name as string) || existing.name,
          unitType: unitTypeName,
          systemPrompt:
            system_prompt !== undefined ? (system_prompt as string) : existing.systemPrompt,
          selfReviewMaxAttempts:
            self_review_max_attempts !== undefined ? (self_review_max_attempts as number) : existing.selfReviewMaxAttempts,
          reviewSubagent,
          implementSubagent,
          phaseConfig,
          workerType: worker_type !== undefined ? (worker_type as string) : existing.workerType,
          workerModel: worker_model !== undefined ? (worker_model as string) : existing.workerModel,
          workerExtraArgs: worker_extra_args !== undefined ? (worker_extra_args as string) : existing.workerExtraArgs,
          workerExecutionMode: workerExecutionMode ?? existing.workerExecutionMode,
          workerRuntime: workerRuntimeVal ?? existing.workerRuntime,
          sleepAfterPush: sleep_after_push !== undefined ? !!sleep_after_push : existing.sleepAfterPush,
        });
        return { ok: true as const };
      } catch (err: unknown) {
        return reply.status(500).send({ error: (err as Error).message });
      }
    },
  );

  // ── DELETE /api/units/:id ──
  registerRoute(
    fastify,
    'DELETE /api/units/:id',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!unitRepo.findById(id))
        return reply.status(404).send({ error: 'Unit not found' });
      unitRepo.delete(id);
      return { ok: true as const };
    },
  );

  // ── POST /api/units/:id/execute ──
  registerRoute(
    fastify,
    'POST /api/units/:id/execute',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!unitRepo.findById(id))
        return reply.status(404).send({ error: 'Unit not found' });
      const { taskId, force } = request.body as { taskId?: number; force?: boolean };
      if (!taskId) return reply.status(400).send({ error: 'taskId required' });
      try {
        const task = taskRepo.findById(taskId);
        if (task) {
          assertLegacyStart(task);
          const sn = resolveTaskServerName(task, projectServerRepo);
          if (sn) {
            const srv = serverRepo.findByName(sn);
            if (srv) {
              muxDriverRegistry.resolve(srv);
            }
          }
        }
        await executeTaskUseCase.execute(id, taskId, { force: force === true });
        return { ok: true as const };
      } catch (err: unknown) {
        if (err instanceof ThreadError && (err.code === 'parent_archived' || err.code === 'thread_archived'))
          return reply.status(409).send({ error: err.message, code: err.code });
        if (err instanceof MuxDriverUnavailableError)
          return reply.status(503).send({ error: 'mux_driver_unavailable', kind: err.kind });
        if (err instanceof ResourceExhaustedError)
          return reply.status(409).send({ error: 'insufficient_resources', resources: err.status });
        if (replyToExecutionGateError(err, reply)) return reply;
        if (replyToRunEngineError(err, reply)) return reply;
        // Same answer as mapAppError gives: the reason in `error`, the kind in `code` (the UI words it as a host OS limit).
        if (err instanceof HostProfileError)
          return reply.status(501).send({ error: err.message, code: err.code });
        return reply.status(400).send({ error: (err as Error).message });
      }
    },
  );

  // ── POST /api/units/:id/follow-up ──
  registerRoute(
    fastify,
    'POST /api/units/:id/follow-up',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const unit = unitRepo.findById(id);
      if (!unit)
        return reply.status(404).send({ error: 'Unit not found' });
      const { taskId, comment, phaseNames } = request.body as { taskId?: number; comment?: string; phaseNames?: string[] };
      if (!taskId) return reply.status(400).send({ error: 'taskId required' });
      if (!comment || !comment.trim()) return reply.status(400).send({ error: 'comment required' });
      const task = taskRepo.findById(taskId);
      if (task) assertLegacyContinuation(task);

      // Build the final message: resolved Sidekick bodies for the selected phases + user comment.
      // `phaseNames` is the primary parameter (array of phase name strings).
      let finalComment = comment.trim();

      const ut = unitTypeLoader.get(unit.unitType);
      const utPhaseNames = ut ? ut.phases.map((p) => p.name) : [];

      const phases: string[] = phaseNames
        ? phaseNames.filter((n) => utPhaseNames.includes(n))
        : [];
      if (phases.length > 0 && ut) {
        try {
          const phaseSection = phases
            .map((phase) => {
              const phaseDef = ut.phases.find((p) => p.name === phase);
              if (!phaseDef) throw new Error(`Phase "${phase}" not found in unitType "${unit.unitType}"`);
              const sidekick = resolvePhaseSidekick(sidekickLoader, phase, unit.phaseConfig, phaseDef);
              return `## Phase: ${phase}\n${sidekick.body}`;
            })
            .join('\n\n');
          finalComment = `${phaseSection}\n\n## User Instructions\n${finalComment}`;
        } catch (err: unknown) {
          return reply.status(400).send({ error: (err as Error).message });
        }
      }

      try {
        await executeTaskUseCase.followUp(id, taskId, finalComment, { phaseNames: phases });
        return { ok: true as const };
      } catch (err: unknown) {
        if (err instanceof ThreadError && (err.code === 'parent_archived' || err.code === 'thread_archived'))
          return reply.status(409).send({ error: err.message, code: err.code });
        if (replyToExecutionGateError(err, reply)) return reply;
        if (replyToRunEngineError(err, reply)) return reply;
        // Same answer as mapAppError gives (the reason in `error`, `unsupported_os` in `code`), as the execute route does.
        if (err instanceof HostProfileError)
          return reply.status(501).send({ error: err.message, code: err.code });
        return reply.status(400).send({ error: (err as Error).message });
      }
    },
  );

  // ── POST /api/units/:id/stop ──
  registerRoute(
    fastify,
    'POST /api/units/:id/stop',
    async (request) => {
      const id = parseInt(request.params.id, 10);
      const { taskId } = (request.body as { taskId?: number }) || {};
      const stopped = executeTaskUseCase.stop(id, taskId);
      return { ok: true as const, stopped };
    },
  );

  // ── POST /api/units/:id/approve-plan ──
  registerRoute(
    fastify,
    'POST /api/units/:id/approve-plan',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const unit = unitRepo.findById(id);
      if (!unit) return reply.status(404).send({ error: 'Unit not found' });

      const { taskId, approved, feedback } = request.body as {
        taskId?: number;
        approved?: boolean;
        feedback?: string;
      };
      if (!taskId) return reply.status(400).send({ error: 'taskId required' });
      if (approved === undefined) return reply.status(400).send({ error: 'approved required' });

      const task = taskRepo.findById(taskId);
      if (!task || task.status !== ('phase_review' as TaskStatus)) {
        return reply.status(400).send({ error: 'Task is not in phase_review state' });
      }
      assertLegacyContinuation(task);

      // Both branches below that actually resume a worker (feedback-driven
      // followUp / approved resumeStateMachine) need the resolved server for
      // the untrusted-input execution gate (Issue #328) — resolved once here
      // and gate-checked synchronously in each branch, BEFORE either mutates
      // task.status/currentPhase or persists `feedback`. Previously those
      // mutations ran first and the resume call was fire-and-forget with
      // `.catch(() => {})`: a gate block silently discarded `feedback` (never
      // persisted anywhere else) while leaving the task stuck in a status
      // ('running'/'planning' or 'running'/'implementing') that no longer
      // matched what actually happened (sixth-round review finding 1, same
      // failure mode as /api/tasks/:id/answer).
      //
      // Gate checks below pass 'resume_await_plan_review', NOT plain
      // 'resume' (seventh-round review symptom A): `feedback` is not
      // persisted anywhere until AFTER the gate check passes, so a block here
      // must not auto-resume via resumeStateMachine() on approval — that
      // would restart the task without ever delivering the feedback the
      // human just typed. The approval handler (approve-execution below)
      // instead restores task.status to 'phase_review' and leaves it for the
      // human to resubmit this same approve-plan call. See the transition
      // table on Task.pendingOperation.
      const resolvedServerName = resolveTaskServerName(task, projectServerRepo);
      const server = resolvedServerName ? serverRepo.findByName(resolvedServerName) : null;
      if (!server) return reply.status(404).send({ error: 'Server not found' });

      // Delegates to failAsyncTaskOperation() (tasks/execution/AppendLog.ts)
      // — the same shared helper approve-execution's failApprovedOperation
      // and POST /api/tasks/:id/answer's follow-up catch use, so this
      // failure ALSO emits on the shared events EventEmitter (not just
      // logRepo.append()), and therefore reaches other connected clients as
      // a `task:status` WS event / push notification instead of leaving
      // them stuck showing `phase_review` forever.
      const run = taskRepo.continueRun(taskId);
      const failResumedOperation = (op: string, err: unknown): void => {
        failAsyncTaskOperation({ taskRepo, logRepo, events: executeTaskUseCase.events, log: request.log }, run, id, op, err, `approve-plan ${op} failed`);
      };

      if (!approved) {
        // Rejected
        if (feedback) {
          // Send feedback and restart planning via followUp. The task/run seen at the top are checked again under the
          // thread lock; a concurrent decision that changed them wins and this one writes nothing (409 plan_outdated).
          try {
            executeTaskUseCase.enforceExecutionGate(task, id, { operation: 'resume_await_plan_review', run });
          } catch (err) {
            if (replyToExecutionGateError(err, reply)) return reply;
            throw err;
          }
          let resolveStarted!: () => void;
          let rejectStarted!: (err: unknown) => void;
          const started = new Promise<void>((resolve, reject) => {
            resolveStarted = resolve;
            rejectStarted = reject;
          });
          let didStart = false;
          executeTaskUseCase.followUp(id, taskId, feedback, {
            expected: { run, statuses: ['phase_review'], planMarkdown: task.planMarkdown },
            transition: (_task, currentRun) => {
              logRepo.append(currentRun, id, 'status_change', { status: 'plan_changes_requested', feedback });
              taskRepo.updateStatus(currentRun, 'running');
              taskRepo.updateCurrentPhase(currentRun, 'planning');
            },
            onStarted: () => {
              didStart = true;
              resolveStarted();
            },
          }).then(
            () => {
              if (!didStart) rejectStarted(new Error('The plan follow-up ended before it started'));
            },
            (err: unknown) => {
              if (didStart) {
                failResumedOperation('follow-up', err);
                return;
              }
              rejectStarted(err);
            },
          );
          try {
            await started;
          } catch (err) {
            if (err instanceof OutdatedStartError || err instanceof RunReplacedError) {
              return reply.status(409).send({ error: err.message, code: 'plan_outdated' });
            }
            if (err instanceof ThreadError) {
              return reply.status(409).send({ error: err.message, code: err.code });
            }
            if (err instanceof TaskNotFoundError) {
              return reply.status(404).send({ error: 'Task not found' });
            }
            if (replyToExecutionGateError(err, reply)) return reply;
            // The feedback did not start the worker: keep it in the run's log and leave the plan and status as they were, so it can be sent again.
            appendLogAndEmit(logRepo, executeTaskUseCase.events, run, id, 'user_comment', { text: feedback });
            throw err;
          }
        } else {
          // No feedback = full rejection — no worker is resumed, so no gate check needed.
          logRepo.append(run, id, 'status_change', { status: 'plan_rejected' });
          taskRepo.updateStatus(run, 'failed' as TaskStatus);
        }
        return { ok: true as const };
      }

      // Approved - resume execution from implementing phase. Same
      // 'resume_await_plan_review' operation as the rejected-with-feedback
      // branch above: an approved-with-feedback plan appends `feedback` to
      // planMarkdown only AFTER this gate check passes (below), so a block
      // here must not auto-resume either — see the comment above this
      // handler and the transition table on Task.pendingOperation.
      try {
        executeTaskUseCase.enforceExecutionGate(task, id, { operation: 'resume_await_plan_review', run });
      } catch (err) {
        if (replyToExecutionGateError(err, reply)) return reply;
        throw err;
      }
      let resolveResumeStarted!: () => void;
      let rejectResumeStarted!: (err: unknown) => void;
      const resumeStarted = new Promise<void>((resolve, reject) => {
        resolveResumeStarted = resolve;
        rejectResumeStarted = reject;
      });
      let didResumeStart = false;
      executeTaskUseCase.resumeStateMachine(id, run, {
        expected: { run, statuses: ['phase_review'], planMarkdown: task.planMarkdown },
        transition: (currentTask, currentRun) => {
          logRepo.append(currentRun, id, 'status_change', { status: 'plan_approved', feedback: feedback || undefined });
          if (feedback) {
            const plan = currentTask.planMarkdown || '';
            taskRepo.updateRun(currentRun, { planMarkdown: plan + '\n\n### 追加指示\n' + feedback });
          }
          taskRepo.updateStatus(currentRun, 'running');
          taskRepo.updateCurrentPhase(currentRun, 'implementing');
        },
        onStarted: () => {
          didResumeStart = true;
          resolveResumeStarted();
        },
      }).then(
        () => {
          if (!didResumeStart) rejectResumeStarted(new Error('The plan resume ended before it started'));
        },
        (err: unknown) => {
          if (didResumeStart) {
            failResumedOperation('resume', err);
            return;
          }
          rejectResumeStarted(err);
        },
      );
      try {
        await resumeStarted;
      } catch (err) {
        if (err instanceof OutdatedStartError || err instanceof RunReplacedError) {
          return reply.status(409).send({ error: err.message, code: 'plan_outdated' });
        }
        if (err instanceof ThreadError) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        if (err instanceof TaskNotFoundError) {
          return reply.status(404).send({ error: 'Task not found' });
        }
        if (replyToExecutionGateError(err, reply)) return reply;
        // The approval did not start the worker: keep its feedback in the run's log and leave the plan and status as they were.
        if (feedback) appendLogAndEmit(logRepo, executeTaskUseCase.events, run, id, 'user_comment', { text: feedback });
        throw err;
      }
      return { ok: true as const };
    },
  );

  // POST /api/units/:id/approve-execution was removed (Issue #328 hardening
  // follow-up): it approved the SAME untrusted-input execution gate as
  // POST /api/tasks/:id/approve-execution (modules/tasks/routes.ts,
  // decideExecutionApproval()) but never required the `fingerprint` the
  // TOCTOU close (Issue #328 review fix 1) depends on — a second reachable
  // path to the same approval that skipped the one check fix 1 exists for.
  // Approval is task-scoped (matches the design: a human approves running
  // a specific TASK, not a Unit) and now has exactly one entry point.

  // ── GET /api/units/:id/logs ──
  registerRoute(
    fastify,
    'GET /api/units/:id/logs',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!unitRepo.findById(id))
        return reply.status(404).send({ error: 'Unit not found' });
      return logRepo.findByUnit(id);
    },
  );

  done();
};

export default unitsRoutes;
