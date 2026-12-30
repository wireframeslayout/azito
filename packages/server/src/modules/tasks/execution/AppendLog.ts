import type { EventEmitter } from 'events';
import type { IExecutionLogRepository, LogType } from '../ExecutionLog';
import type { ITaskRepository } from '../Task';
import type { RunRef } from '../../runs/Run';
import { runFailureOf } from '../../runs/failedInRun';
import { ThreadError } from '../../threads/Thread';
import { ExecutionGatePendingApprovalError } from './ExecutionGateErrors';

/**
 * Writes an execution-log entry AND emits it on the shared task-events
 * EventEmitter (Issue #328 fifteenth-round review) — the single thing that
 * turns a `'status_change'` entry into a live browser notification: see
 * buildServer.ts's "Task status → NotificationBus bridge" and "Push
 * notifications on task status changes", both of which subscribe to this
 * same emitter's `'log'` event, not to the execution_log TABLE.
 *
 * `IExecutionLogRepository.append()` alone only persists a row — nothing
 * reads that table to drive a live notification. Before this function
 * existed, TaskRestoreService.restore() and WindowRespawnService's
 * execution-gate enforcement called `logRepo.append()` directly (its own
 * inline comment in TaskRestoreService.ts claimed otherwise — see that
 * file's Issue #328 fifteenth-round review fix), so a `pending_approval`
 * block from either path was recorded in the DB but never reached a human:
 * no WS `task:status` event, no push notification, no live UI update.
 * `WindowRespawnService.enforceExecutionGate` additionally never wrote a
 * `'status_change'` entry at all for that case, only a `'command'` one.
 *
 * ExecuteTaskUseCase (and PhaseLoopRunner, which shares ExecuteTaskUseCase's
 * private `appendLog` via constructor injection) already paired
 * `logRepo.append()` with `events.emit('log', ...)` correctly — this
 * function is now the ONE place that pairing lives, shared by
 * ExecuteTaskUseCase, TaskRestoreService, and WindowRespawnService, so a
 * future execution-gate call site can't reintroduce the same silent-log bug
 * by calling `logRepo.append()` on its own.
 */
export function appendLogAndEmit(
  logRepo: IExecutionLogRepository,
  events: EventEmitter,
  run: RunRef,
  unitId: number,
  type: LogType,
  content: unknown,
): void {
  const isCurrent = logRepo.append(run, unitId, type, content);
  // A status from a run that a later one replaced is kept on that run, and announced to nobody.
  if (!isCurrent && type === 'status_change') return;
  emitCommittedLog(events, run, unitId, type, content);
}

/** Announces a log entry that was persisted as part of an already committed transaction. */
export function emitCommittedLog(
  events: EventEmitter,
  run: RunRef,
  unitId: number,
  type: LogType,
  content: unknown,
): void {
  const { taskId } = run;
  events.emit('log', { taskId, unitId, type, content, createdAt: new Date().toISOString() });
}

/**
 * Minimal logger shape this module needs — just `error()`, matching both
 * Fastify's `request.log` and the `ApprovalLogger` used elsewhere in this
 * package, so callers don't have to depend on either type directly.
 */
export interface FailureLogger {
  error(obj: unknown, msg?: string): void;
}

/**
 * Shared failure handler for a fire-and-forget async resume/execute call
 * (`.catch(...)` on `followUp()`/`resumeStateMachine()`/`execute()`) that
 * has ALREADY returned `{ ok: true }` (or similar) to the HTTP caller by the
 * time it rejects. Three call sites — `decideExecutionApproval`'s
 * `failApprovedOperation`, `POST /api/tasks/:id/answer`'s follow-up catch,
 * and `POST /api/units/:id/approve-plan`'s `failResumedOperation` — used to
 * each hand-write this same "log the error, mark the task failed" sequence,
 * and two of the three (answer / approve-plan) wrote the DB transition with
 * a raw `logRepo.append()`/`taskRepo.update()` only, never emitting on the
 * shared `events` EventEmitter — see `appendLogAndEmit`'s doc comment for
 * why that matters: without the emit, no WS `task:status` event and no push
 * notification reach the client, so it sits at `waiting_input`/`phase_review`
 * forever with no visible sign the task actually failed.
 *
 * Always transitions to `'failed'` — every existing call site already did,
 * and this is specifically the "an approved/resumed operation blew up after
 * the fact" case, not a general-purpose failure path.
 */
export function failAsyncTaskOperation(
  deps: { taskRepo: Pick<ITaskRepository, 'updateStatus' | 'findById'>; logRepo: IExecutionLogRepository; events: EventEmitter; log: FailureLogger },
  run: RunRef,
  unitId: number | null,
  operation: string,
  err: unknown,
  logMessage: string,
): void {
  const { taskRepo, logRepo, events, log } = deps;
  const { taskId } = run;
  const message = err instanceof Error ? err.message : String(err);
  // A start refused because its thread was archived while it waited is not a failure: the thread stays archived.
  if (err instanceof ThreadError && (err.code === 'parent_archived' || err.code === 'thread_archived')) {
    const current = taskRepo.findById(taskId);
    if (current && unitId !== null) {
      appendLogAndEmit(logRepo, events, run, unitId, 'status_change', { status: current.status, operation, reason: err.code, message });
    }
    return;
  }
  // A start that asked for approval while it ran left the task at pending_approval with its pendingOperation: report
  // that state, not a failure that would overwrite it.
  if (err instanceof ExecutionGatePendingApprovalError) {
    const current = taskRepo.findById(taskId);
    if (current && unitId !== null) {
      appendLogAndEmit(logRepo, events, run, unitId, 'status_change', {
        status: current.status,
        operation,
        reason: 'execution_pending_approval',
        message,
      });
    }
    return;
  }
  log.error({ err, taskId, operation }, logMessage);
  const failure = runFailureOf(err);
  // An execution makes a run of its own: its error names it, and whether it has recorded the failure already.
  const failedRun = failure?.run ?? run;
  if (unitId !== null) appendLogAndEmit(logRepo, events, failedRun, unitId, 'command', { type: 'approved_operation_failed', operation, message });
  if (failure?.recorded) return;
  taskRepo.updateStatus(failedRun, 'failed');
  if (unitId !== null) {
    appendLogAndEmit(logRepo, events, failedRun, unitId, 'status_change', { status: 'failed', operation, message });
  }
}
