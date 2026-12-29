import { createHash } from 'node:crypto';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { currentRunSql } from '../../../shared/db/currentRun';
import { decideExecutionApproval, type ExecutionApprovalDeps } from '../../tasks/execution/ExecutionApprovalDecision';
import { buildExecutionApprovalView } from '../../tasks/execution/executionApprovalView';
import { resolveUnitId } from '../../tasks/execution/TaskExecutionEnv';
import { itemNumber, SourceRefusal, type AnswerSource, type SourceItem } from '../AnswerSource';

export type ExecutionApprovalAnswer = { action: 'approve'; fingerprint: string } | { action: 'deny' };

type Row = {
  runId: number; taskId: number; projectId: number | null; title: string; createdAt: string; status: string; engine: string;
  endReason: string | null; archivedAt: string | null; latest: number; decisionAnswerId: string | null;
  operation: string | null; windowId: number | null; priorStatus: string | null; followUpBody: string | null; followUpPhases: string | null;
};

export interface ExecutionApprovalSourceDeps extends ExecutionApprovalDeps {
  db: SqliteDatabase;
  scopedAuthEnabled: boolean;
  warn: (message: string) => void;
}

const TITLE_LENGTH = 100;

/** The title may be text from outside: one line, without what would hide or reorder it. */
function oneLine(title: string): string {
  const plain = title.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim();
  return Array.from(plain).slice(0, TITLE_LENGTH).join('');
}

/** Compared so that what is approved is the request the person saw. */
function revOf(row: Row): string {
  return createHash('sha256')
    .update(JSON.stringify([row.runId, row.operation, row.windowId, row.priorStatus, row.followUpBody, row.followUpPhases]))
    .digest('hex');
}

function isOpen(row: Row): boolean {
  return row.status === 'pending_approval' && row.operation !== null && row.latest === 1 && row.archivedAt === null && row.endReason !== 'withdrawn';
}

function itemOf(row: Row): SourceItem {
  return {
    source: 'execution_approval', itemId: String(row.runId), threadId: row.taskId, projectId: row.projectId,
    title: oneLine(row.title), titleKey: 'execution', open: isOpen(row), rev: revOf(row), irreversible: true,
    createdAt: row.createdAt, kind: 'confirm', openFirst: true, choices: [], sessionId: null,
  };
}

/** The executions of tasks with text from outside that wait for a person's approval. */
export function executionApprovalSource(deps: ExecutionApprovalSourceDeps): AnswerSource<ExecutionApprovalAnswer> {
  const select = (where: string, ...params: number[]): Row[] => deps.db.prepare(`
    SELECT r.id AS runId, t.id AS taskId, t.project_id AS projectId, t.title, r.created_at AS createdAt, r.status, r.engine,
      r.end_reason AS endReason, t.archived_at AS archivedAt, r.id = ${currentRunSql('t.id')} AS latest,
      r.decision_answer_id AS decisionAnswerId, r.pending_operation AS operation, r.pending_operation_window_id AS windowId,
      r.pending_operation_prior_status AS priorStatus, r.pending_follow_up_body AS followUpBody,
      r.pending_follow_up_phases AS followUpPhases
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

  return {
    // A run stopped before its first start has no `started_at`, so that is not asked for.
    list: () => select("r.status = 'pending_approval'").filter(isOpen).map(itemOf),
    read: (itemId) => {
      const row = find(itemId);
      return row && itemOf(row);
    },
    detail: async (itemId) => {
      const row = find(itemId);
      if (!row) return null;
      if (!isOpen(row)) return { error: 'Task is not pending execution approval', code: 'not_pending' };
      const task = deps.taskRepo.findByRun({ taskId: row.taskId, runId: row.runId })!;
      const built = await buildExecutionApprovalView(task, deps);
      // In full here: what is approved from the list has to have been seen whole.
      return built.ok ? { ...built.view, pendingFollowUpBody: task.pendingFollowUpBody } : built.refusal;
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
      const task = deps.taskRepo.findByRun({ taskId: row.taskId, runId: row.runId })!;
      const log = {
        error: (context: unknown) => {
          const error = context && typeof context === 'object' && 'err' in context ? context.err : context;
          deps.warn(`[execution-approval] run ${row.runId}: ${error instanceof Error ? error.name : typeof error}`);
        },
        warn: deps.warn,
      };
      const outcome = await decideExecutionApproval(deps, {
        taskId: row.taskId,
        unitId: resolveUnitId(task, deps.projectRepo.findById(task.projectId)),
        approved: answer.action === 'approve',
        fingerprint: answer.action === 'approve' ? answer.fingerprint : undefined,
        origin: 'approval_panel',
        actor,
        answerId,
      }, log);
      // As the route does: a restore that was approved, or is waiting again, took the archived mark off.
      deps.threadArchiveService.conversationsReopened(row.taskId);
      if (outcome.status < 400) return;
      const { code, error } = outcome.body as { code?: string; error: string };
      if (code === 'fingerprint_mismatch') throw new SourceRefusal('changed', error);
      if (code) throw new SourceRefusal(code, error);
      throw new SourceRefusal(isOpen(requireRow(itemId)) ? 'failed' : 'already_answered', error);
    },
  };
}
