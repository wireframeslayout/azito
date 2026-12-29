import { createHash } from 'node:crypto';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { currentRunSql } from '../../../shared/db/currentRun';
import type { ITaskRepository } from '../../tasks/Task';
import type { IUnitRepository } from '../../units/Unit';
import type { IProjectRepository } from '../../projects/Project';
import type { IProjectServerRepository } from '../../projects/ProjectServer';
import type { IServerRepository } from '../../servers/Server';
import type { ExecuteTaskUseCase } from '../../tasks/execution/ExecuteTaskUseCase';
import type { IExecutionLogRepository } from '../../tasks/ExecutionLog';
import { decidePlan } from '../../tasks/execution/PlanDecision';
import { answerQuestions } from '../../tasks/execution/QuestionAnswer';
import { parseQuestionJson } from '../../tasks/execution/QuestionJson';
import { SourceRefusal, type AnswerChoice, type AnswerSource, type SourceItem } from '../AnswerSource';

export type RunDecisionAnswer =
  | { action: 'approve'; comment?: string }
  | { action: 'revise'; comment: string }
  | { action: 'reject' }
  | { action: 'answer'; answers: Array<{ index: number; value: string | number }>; comment?: string };

type Row = {
  runId: number; taskId: number; projectId: number | null; unitId: number | null; status: string; engine: string;
  currentPhase: string | null; planMarkdown: string | null; pendingQuestions: string | null; worktreeBranch: string | null;
  branch: string | null; serverName: string | null; createdAt: string; archivedAt: string | null; latest: number; decisionAnswerId: string | null;
};

export interface RunDecisionSourceDeps {
  db: SqliteDatabase;
  taskRepo: Pick<ITaskRepository, 'findByRun' | 'findById' | 'continueRun' | 'updateRun' | 'updateStatus' | 'updateCurrentPhase' | 'rejectPlan'>;
  unitRepo: Pick<IUnitRepository, 'findById'>;
  projectRepo: Pick<IProjectRepository, 'findById'>;
  projectServerRepo: IProjectServerRepository;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  logRepo: IExecutionLogRepository;
  executeTaskUseCase: Pick<ExecuteTaskUseCase, 'enforceExecutionGate' | 'followUp' | 'resumeStateMachine' | 'events'>;
  warn: (message: string) => void;
}

function parseQuestions(raw: string | null): { value: Array<{ text: string; type: string; options?: string[] }> | null; readable: boolean } {
  try {
    const value = parseQuestionJson(raw);
    if (!Array.isArray(value) || value.some((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return true;
      const q = entry as Record<string, unknown>;
      return typeof q['text'] !== 'string';
    })) {
      return { value: null, readable: false };
    }
    return {
      value: value.map((entry) => {
        const q = entry as Record<string, unknown>;
        return {
          text: q['text'] as string,
          type: typeof q['type'] === 'string' ? q['type'] : 'text',
          ...(Array.isArray(q['options']) && q['options'].every((option) => typeof option === 'string') && { options: q['options'] as string[] }),
        };
      }),
      readable: true,
    };
  } catch {
    return { value: null, readable: false };
  }
}

function hash(status: string, content: string | null): string {
  return createHash('sha256').update(JSON.stringify([status, content])).digest('hex');
}

function questionChoices(questions: ReturnType<typeof parseQuestions>['value']): AnswerChoice[] {
  if (!questions || questions.length !== 1 || questions[0].type !== 'select' || !Array.isArray(questions[0].options)) return [];
  return questions[0].options.map((label, index) => ({
    id: String(index), label, recommended: false,
    answer: { action: 'answer', answers: [{ index: 0, value: index }] },
  }));
}

const refusalCode = (body: Record<string, unknown>, status: number): string => {
  if (body.code === 'plan_outdated' || body.code === 'answer_outdated') return 'changed';
  if (body.code === 'execution_pending_approval' || body.error === 'execution_pending_approval' || body.error === 'execution_denied') return 'execution_approval_required';
  if (body.code === 'thread_archived' || body.code === 'parent_archived') return String(body.code);
  if (status === 400 && (body.error === 'Task is not in phase_review state' || body.error === 'Task is not waiting for answers')) return 'already_answered';
  if (body.error === 'Task not found') return 'not_found';
  return typeof body.code === 'string' ? body.code : 'failed';
};

export function runDecisionSource(deps: RunDecisionSourceDeps): AnswerSource<RunDecisionAnswer> {
  const query = (id?: number): Row[] => {
    const current = currentRunSql('t.id');
    const whereId = id === undefined ? '' : ' AND r.id = ?';
    return deps.db.prepare(`
      SELECT r.id AS runId, t.id AS taskId, t.project_id AS projectId, r.unit_id AS unitId,
        r.status, r.engine, r.current_phase AS currentPhase, r.plan_markdown AS planMarkdown,
        r.pending_questions AS pendingQuestions, r.worktree_branch AS worktreeBranch, t.branch,
        r.server_name AS serverName, r.created_at AS createdAt, t.archived_at AS archivedAt,
        r.id = ${current} AS latest, r.decision_answer_id AS decisionAnswerId
      FROM runs r JOIN tasks t ON t.id = r.task_id
      WHERE r.engine = 'legacy' AND r.started_at IS NOT NULL AND r.end_reason IS NOT 'withdrawn'
        AND (r.status = 'phase_review' OR (r.status = 'waiting_input' AND r.pending_questions IS NOT NULL))
        AND t.archived_at IS NULL ${whereId}
      ORDER BY r.created_at, r.id
    `).all(...(id === undefined ? [] : [id])) as Row[];
  };
  const find = (id: string): Row | null => {
    if (!/^[1-9]\d*$/.test(id)) return null;
    const n = Number(id);
    if (!Number.isSafeInteger(n)) return null;
    const current = currentRunSql('t.id');
    const row = deps.db.prepare(`
      SELECT r.id AS runId, t.id AS taskId, t.project_id AS projectId, r.unit_id AS unitId,
        r.status, r.engine, r.current_phase AS currentPhase, r.plan_markdown AS planMarkdown,
        r.pending_questions AS pendingQuestions, r.worktree_branch AS worktreeBranch, t.branch,
        r.server_name AS serverName, r.created_at AS createdAt, t.archived_at AS archivedAt,
        r.id = ${current} AS latest, r.decision_answer_id AS decisionAnswerId
      FROM runs r JOIN tasks t ON t.id = r.task_id WHERE r.id = ?
    `).get(n) as Row | undefined;
    return row ?? null;
  };
  const itemOf = (row: Row): SourceItem => {
    const isPlan = row.status === 'phase_review';
    const parsed = parseQuestions(row.pendingQuestions);
    const first = parsed.value?.[0]?.text;
    return {
      source: 'run_decision', itemId: String(row.runId), threadId: row.taskId, projectId: row.projectId,
      title: isPlan ? (row.currentPhase ?? '') : (first?.slice(0, 100) ?? ''),
      ...(isPlan ? { titleKey: 'plan' } : {}), open: row.latest === 1 && row.archivedAt === null
        && (isPlan || (row.status === 'waiting_input' && row.pendingQuestions !== null)),
      rev: hash(row.status, isPlan ? row.planMarkdown : row.pendingQuestions), irreversible: false,
      createdAt: row.createdAt, kind: isPlan ? 'confirm' : 'todo', openFirst: isPlan,
      choices: isPlan ? [] : questionChoices(parsed.value), sessionId: null,
    };
  };
  const requireRow = (itemId: string): Row => {
    const row = find(itemId);
    if (!row) throw new SourceRefusal('not_found', 'No such run decision');
    return row;
  };
  return {
    list: () => query().filter((row) => row.latest === 1 && row.archivedAt === null).map(itemOf),
    read: (itemId) => {
      const row = find(itemId);
      return row?.engine === 'legacy' ? itemOf(row) : null;
    },
    detail: async (itemId) => {
      const row = find(itemId);
      if (!row || row.engine !== 'legacy') return null;
      const parsed = parseQuestions(row.pendingQuestions);
      return {
        taskId: row.taskId, unitId: row.unitId, phase: row.currentPhase,
        branch: row.worktreeBranch ?? row.branch, serverName: row.serverName,
        plan: row.planMarkdown, questions: parsed.value, questionsReadable: parsed.readable,
      };
    },
    check: (itemId, answer) => {
      const row = requireRow(itemId);
      if (row.engine !== 'legacy') throw new SourceRefusal('not_found', 'No such run decision');
      if (row.latest !== 1 || row.archivedAt !== null) throw new SourceRefusal('already_answered', 'The run decision is no longer open');
      if (row.status === 'phase_review') {
        if (answer.action === 'answer') throw new SourceRefusal('invalid_answer', 'This run is waiting for plan approval');
        if (answer.action === 'revise' && !answer.comment.trim()) throw new SourceRefusal('comment_required', 'A revision request needs instructions');
        return;
      }
      if (row.status !== 'waiting_input' || row.pendingQuestions === null || answer.action !== 'answer') {
        throw new SourceRefusal('already_answered', 'The run is not waiting for this answer');
      }
      const parsed = parseQuestions(row.pendingQuestions);
      if (!parsed.value) {
        if (answer.answers.some((a) => a.index !== 0 || typeof a.value !== 'string')) throw new SourceRefusal('invalid_answer', 'Unreadable questions accept a free-text answer');
        return;
      }
      const seen = new Set<number>();
      for (const a of answer.answers) {
        const q = parsed.value[a.index];
        if (!q || seen.has(a.index)) throw new SourceRefusal('invalid_answer', 'An answer index is outside the current questions');
        seen.add(a.index);
        if (q.type === 'select' && typeof a.value === 'number' && (!Number.isInteger(a.value) || !q.options || a.value < 0 || a.value >= q.options.length)) {
          throw new SourceRefusal('invalid_answer', 'A selected option is outside the current choices');
        }
      }
    },
    answer: async (itemId, { rev, answer, answerId }) => {
      let row = requireRow(itemId);
      if (row.engine !== 'legacy') throw new SourceRefusal('not_found', 'No such run decision');
      if (row.archivedAt !== null) throw new SourceRefusal('thread_archived', 'The thread was archived');
      if (row.latest !== 1) throw new SourceRefusal('already_answered', 'A newer run replaced this decision');
      const wasPlan = answer.action !== 'answer';
      if ((wasPlan ? row.status !== 'phase_review' : row.status !== 'waiting_input') || (!wasPlan && row.pendingQuestions === null)) {
        if (row.decisionAnswerId === answerId) return;
        throw new SourceRefusal('already_answered', 'The run is no longer waiting for this decision');
      }
      if (!(row.decisionAnswerId === answerId && wasPlan) && hash(row.status, wasPlan ? row.planMarkdown : row.pendingQuestions) !== rev) {
        throw new SourceRefusal('changed', 'The plan or questions changed');
      }
      const task = deps.taskRepo.findByRun({ taskId: row.taskId, runId: row.runId });
      if (!task) throw new SourceRefusal('not_found', 'Task not found');
      const unitId = row.unitId ?? task.unitId ?? deps.projectRepo.findById(task.projectId)?.defaultUnitId;
      if (!unitId) throw new SourceRefusal('failed', 'Task has no unit assigned');
      const logger = { error: (context: unknown) => {
        const error = context && typeof context === 'object' && 'err' in context ? context.err : context;
        const name = error instanceof Error ? error.name : typeof error;
        deps.warn(`[run-decision] run ${row.runId} failed after start (${name})`);
      } };
      const result = wasPlan
        ? await decidePlan({
          taskRepo: deps.taskRepo, unitRepo: deps.unitRepo, projectServerRepo: deps.projectServerRepo,
          serverRepo: deps.serverRepo, logRepo: deps.logRepo, executeTaskUseCase: deps.executeTaskUseCase, log: logger,
        }, {
          unitId, taskId: row.taskId,
          approved: answer.action === 'approve',
          feedback: answer.action === 'revise' ? answer.comment : answer.action === 'approve' ? answer.comment : undefined,
          answerId,
        })
        : answer.action === 'answer'
          ? await answerQuestions({
            taskRepo: deps.taskRepo, unitRepo: deps.unitRepo, projectRepo: deps.projectRepo,
            projectServerRepo: deps.projectServerRepo, serverRepo: deps.serverRepo, logRepo: deps.logRepo,
            executeTaskUseCase: deps.executeTaskUseCase, log: logger,
          }, { taskId: row.taskId, answers: answer.answers, additionalComment: answer.comment, answerId })
          : { status: 400, body: { error: 'Task is not waiting for a plan decision' } };
      if (result.status >= 400) throw new SourceRefusal(refusalCode(result.body, result.status), typeof result.body.error === 'string' ? result.body.error : 'The decision could not be delivered');
      row = requireRow(itemId);
      if (row.decisionAnswerId === answerId && (wasPlan ? row.status === 'phase_review' : row.status === 'waiting_input')) return;
    },
  };
}
