import { createHash } from 'node:crypto';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { currentRunSql } from '../../../shared/db/currentRun';
import {
  decideExecutionApproval, PendingWindowMissingError, ServerUnaskableError, tidyDeniedRestore, type ExecutionApprovalDeps,
} from '../../tasks/execution/ExecutionApprovalDecision';
import { buildExecutionApprovalView } from '../../tasks/execution/executionApprovalView';
import { resolveUnitId } from '../../tasks/execution/TaskExecutionEnv';
import { itemNumber, SourceRefusal, type AnswerSource, type SourceItem } from '../AnswerSource';

export type ExecutionApprovalAnswer = { action: 'approve'; fingerprint: string } | { action: 'deny' };

type Row = {
  runId: number; taskId: number; projectId: number | null; title: string; createdAt: string; status: string; engine: string;
  endReason: string | null; archivedAt: string | null; latest: number; decisionAnswerId: string | null;
  operation: string | null; windowId: number | null; priorStatus: string | null; followUpBody: string | null; followUpPhases: string | null;
  round: number;
};

export interface ExecutionApprovalSourceDeps extends ExecutionApprovalDeps {
  db: SqliteDatabase;
  scopedAuthEnabled: boolean;
  warn: (message: string) => void;
}
import { waitNumbers } from '../../tasks/waitNumber';

const TITLE_LENGTH = 100;

/** The title may be text from outside: one line, without what would hide or reorder it, or takes no width. */
function oneLine(title: string): string {
  const plain = title.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').trim();
  return Array.from(plain).slice(0, TITLE_LENGTH).join('');
}

/** Compared so that what is approved is the request the person saw. */
function revOf(row: Row): string {
  return createHash('sha256')
    .update(JSON.stringify([row.runId, row.round, row.operation, row.windowId, row.priorStatus, row.followUpBody, row.followUpPhases]))
    .digest('hex');
}

function isOpen(row: Row): boolean {
  return row.status === 'pending_approval' && row.operation !== null && row.latest === 1 && row.archivedAt === null && row.endReason !== 'withdrawn';
}

/** Whether what was decided at this wait was a restore: its `rev` is the one a waiting restore had. */
function wasRestore(row: Row, rev: string): boolean {
  return revOf({ ...row, operation: 'restore', windowId: null, priorStatus: 'archived', followUpBody: null, followUpPhases: null }) === rev;
}

function itemOf(row: Row, numbers: ReadonlyMap<number, number>): SourceItem {
  const waitNo = numbers.get(row.runId);
  return {
    ...(waitNo !== undefined && { waitNo }),
    source: 'execution_approval', itemId: String(row.runId), threadId: row.taskId, projectId: row.projectId,
    title: oneLine(row.title), titleKey: 'execution', open: isOpen(row), rev: revOf(row), irreversible: true,
    createdAt: row.createdAt, kind: 'confirm', openFirst: true, choices: [], commentable: null, sessionId: null,
  };
}

/** The executions of tasks with text from outside that wait for a person's approval. */
export function executionApprovalSource(deps: ExecutionApprovalSourceDeps): AnswerSource<ExecutionApprovalAnswer> {
  const select = (where: string, ...params: number[]): Row[] => deps.db.prepare(`
    SELECT r.id AS runId, t.id AS taskId, t.project_id AS projectId, t.title, r.created_at AS createdAt, r.status, r.engine,
      r.end_reason AS endReason, t.archived_at AS archivedAt, r.id = ${currentRunSql('t.id')} AS latest,
      r.decision_answer_id AS decisionAnswerId, r.pending_operation AS operation, r.pending_operation_window_id AS windowId,
      r.pending_operation_prior_status AS priorStatus, r.pending_follow_up_body AS followUpBody,
      r.pending_follow_up_phases AS followUpPhases, r.approval_round AS round
    FROM runs r JOIN tasks t ON t.id = r.task_id
    WHERE r.engine = 'legacy' AND ${where}
    ORDER BY r.created_at, r.id
  `).all(...params) as Row[];
  const find = (itemId: string): Row | null => {
    const id = itemNumber(itemId);
    return id === null ? null : select('r.id = ?', id)[0] ?? null;
  };
  const requireRow = (itemId: string): Row => {
    const row = find(itemId);
    if (!row) throw new SourceRefusal('not_found', 'No such execution approval');
    return row;
  };
  const requireOpen = (row: Row): void => {
    if (!isOpen(row)) throw new SourceRefusal('already_answered', 'The execution does not wait for an approval any more');
  };

  /** Fixed words: what a server or the cleanup said can hold addresses and paths, so it goes to the log only. */
  const worded = (runId: number, cause: unknown, error: string, code: string): { error: string; code: string } => {
    deps.warn(`[execution-approval] run ${runId}: ${cause instanceof Error ? cause.message : String(cause)}`);
    return { error, code };
  };
  const unavailable = (runId: number, cause: unknown): { error: string; code: string } => {
    if (cause instanceof PendingWindowMissingError) {
      return worded(runId, cause, 'The window this run would start again no longer exists', 'pending_operation_window_missing');
    }
    if (cause instanceof ServerUnaskableError) return worded(runId, cause, 'The server could not be asked what would run', 'server_unreachable');
    return worded(runId, cause, 'What would run could not be put together', 'manifest_unavailable');
  };
  const cleanupPending = (runId: number, cause: unknown): SourceRefusal => {
    const error = 'The restore was denied, but cleaning it up did not finish. Archive the task again to finish.';
    return new SourceRefusal(worded(runId, cause, error, 'cleanup_pending').code, error);
  };

  return {
    // A run stopped before its first start has no `started_at`, so that is not asked for.
    list: () => {
      const rows = select("r.status = 'pending_approval'").filter(isOpen);
      const numbers = waitNumbers(deps.db, rows.map(({ runId }) => ({ runId, status: 'pending_approval' })));
      return rows.map((row) => itemOf(row, numbers));
    },
    read: (itemId) => {
      const row = find(itemId);
      return row && itemOf(row, waitNumbers(deps.db, [{ runId: row.runId, status: 'pending_approval' }]));
    },
    detail: async (itemId) => {
      const row = find(itemId);
      if (!row) return null;
      if (!isOpen(row)) return { error: 'Task is not pending execution approval', code: 'not_pending' };
      const task = deps.taskRepo.findByRun({ taskId: row.taskId, runId: row.runId })!;
      const built = await buildExecutionApprovalView(task, deps);
      // In full here: what is approved from the list has to have been seen whole.
      return built.ok ? { ...built.view, pendingFollowUpBody: task.pendingFollowUpBody } : unavailable(row.runId, built.cause);
    },
    check: (itemId) => requireOpen(requireRow(itemId)),
    answer: async (itemId, { rev, answer, answerId, actor }) => {
      const row = requireRow(itemId);
      const taken = row.decisionAnswerId === answerId && row.status !== 'pending_approval';
      // A later run has taken its place: the decision of this one was made.
      if (taken && row.latest !== 1) return;
      if (!taken) {
        requireOpen(row);
        if (revOf(row) !== rev) throw new SourceRefusal('changed', 'What waits for an approval changed');
      }
      const run = { taskId: row.taskId, runId: row.runId };
      const task = deps.taskRepo.findByRun(run)!;
      const unitId = resolveUnitId(task, deps.projectRepo.findById(task.projectId));
      // The restore was denied and the hub stopped before the thread was put away: the rest is done now.
      if (taken && answer.action === 'deny' && row.status === 'failed' && wasRestore(row, rev)) {
        const tidied = await tidyDeniedRestore(deps, run, unitId, row.taskId, actor);
        if (tidied.status >= 400) throw cleanupPending(row.runId, tidied.cause);
        return;
      }
      const log = {
        error: (context: unknown) => {
          const error = context && typeof context === 'object' && 'err' in context ? context.err : context;
          deps.warn(`[execution-approval] run ${row.runId}: ${error instanceof Error ? error.name : typeof error}`);
        },
        warn: deps.warn,
      };
      let outcome;
      try {
        outcome = await decideExecutionApproval(deps, {
          taskId: row.taskId,
          unitId,
          approved: answer.action === 'approve',
          fingerprint: answer.action === 'approve' ? answer.fingerprint : undefined,
          origin: 'approval_panel',
          actor,
          answerId,
        }, log);
      } catch (err) {
        // What throws after a denial was written is its cleanup.
        if (answer.action === 'deny' && requireRow(itemId).decisionAnswerId === answerId) throw cleanupPending(row.runId, err);
        throw err;
      }
      // As the route does: a restore that was approved, or is waiting again, took the archived mark off.
      deps.threadArchiveService.conversationsReopened(row.taskId);
      if (outcome.status < 400) return;
      const { code, error } = outcome.body as { code?: string; error: string };
      if (code === 'fingerprint_mismatch') throw new SourceRefusal('changed', error);
      if (code === 'cleanup_pending') throw cleanupPending(row.runId, outcome.cause);
      if (outcome.cause !== undefined) {
        const refusal = unavailable(row.runId, outcome.cause);
        throw new SourceRefusal(refusal.code, refusal.error);
      }
      // No longer the wait that was answered: decided meanwhile, whether or not another has begun.
      const now = requireRow(itemId);
      throw new SourceRefusal(isOpen(now) && now.round === row.round ? 'failed' : 'already_answered', error);
    },
  };
}
