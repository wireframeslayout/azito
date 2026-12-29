import type { ITaskDecisionRepository, ITaskRepository } from '../Task';
import type { IUnitRepository } from '../../units/Unit';
import type { IProjectRepository } from '../../projects/Project';
import type { IProjectServerRepository } from '../../projects/ProjectServer';
import type { IServerRepository } from '../../servers/Server';
import type { IExecutionLogRepository } from '../ExecutionLog';
import type { ExecuteTaskUseCase } from './ExecuteTaskUseCase';
import type { FailureLogger } from './AppendLog';
import { emitCommittedLog, failAsyncTaskOperation } from './AppendLog';
import { OutdatedStartError } from './OutdatedStartError';
import { RunReplacedError } from '../../../shared/runReplaced';
import { TaskNotFoundError } from './TaskNotFoundError';
import { ThreadError } from '../../threads/Thread';
import { ExecutionGateDeniedError, ExecutionGatePendingApprovalError } from './ExecutionGate';
import { resolveTaskServerName } from './TaskExecutionEnv';
import { RunEngineUnsupportedError } from '../../runs/runEngine';
import { parseQuestionJson, readQuestionJson } from './QuestionJson';

export interface QuestionAnswerDeps {
  taskRepo: Pick<ITaskRepository, 'findById' | 'continueRun' | 'updateStatus'> & Pick<ITaskDecisionRepository, 'recordDecisionTransition'>;
  unitRepo: Pick<IUnitRepository, 'findById'>;
  projectRepo: Pick<IProjectRepository, 'findById'>;
  projectServerRepo: IProjectServerRepository;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  logRepo: IExecutionLogRepository;
  executeTaskUseCase: Pick<ExecuteTaskUseCase, 'enforceExecutionGate' | 'followUp' | 'events'>;
  log: FailureLogger;
}

export type QuestionAnswerInput = { taskId: number; answers: Array<{ index: number; value: string | number }>; additionalComment?: string; answerId: string | null };
export type QuestionAnswerResult = { status: number; body: Record<string, unknown> };
const ok = (): QuestionAnswerResult => ({ status: 200, body: { ok: true } });

function refusal(err: unknown): QuestionAnswerResult | null {
  if (err instanceof OutdatedStartError || err instanceof RunReplacedError) return { status: 409, body: { error: err.message, code: 'answer_outdated' } };
  if (err instanceof ThreadError) return { status: 409, body: { error: err.message, code: err.code } };
  if (err instanceof TaskNotFoundError) return { status: 404, body: { error: 'Task not found' } };
  if (err instanceof ExecutionGatePendingApprovalError) return { status: 409, body: { error: 'execution_pending_approval', message: err.message } };
  if (err instanceof ExecutionGateDeniedError) return { status: 403, body: { error: 'execution_denied', message: err.message } };
  if (err instanceof RunEngineUnsupportedError) return { status: 409, body: { error: err.message, code: 'run_engine_unsupported' } };
  return null;
}

export async function answerQuestions(deps: QuestionAnswerDeps, input: QuestionAnswerInput): Promise<QuestionAnswerResult> {
  const { taskRepo, executeTaskUseCase, logRepo } = deps;
  const task = taskRepo.findById(input.taskId);
  if (!task) return { status: 404, body: { error: 'Task not found' } };
  if (task.runEngine === 'steps') return { status: 409, body: { error: new RunEngineUnsupportedError(task.id, task.runEngine).message, code: 'run_engine_unsupported' } };
  if (task.status !== 'review' && task.status !== 'waiting_input') return { status: 400, body: { error: 'Task is not waiting for answers' } };
  const project = deps.projectRepo.findById(task.projectId);
  const unitId = task.unitId ?? project?.defaultUnitId ?? null;
  if (!unitId) return { status: 400, body: { error: 'Task has no unit assigned and its project has no default unit' } };
  if (!deps.unitRepo.findById(unitId)) return { status: 404, body: { error: 'Unit not found' } };
  const serverName = resolveTaskServerName(task, deps.projectServerRepo);
  if (!serverName || !deps.serverRepo.findByName(serverName)) return { status: 404, body: { error: 'Server not found' } };
  const run = taskRepo.continueRun(input.taskId);
  try {
    executeTaskUseCase.enforceExecutionGate(task, unitId, { operation: 'resume_await_answer', run });
    let questions: Array<{ text: string; type?: string; options?: string[] }> = [];
    let unreadableQuestions = false;
    if (task.pendingQuestions) {
      try {
        if (input.answerId === null) {
          const parsed = parseQuestionJson(task.pendingQuestions);
          questions = parsed as Array<{ text: string; type?: string; options?: string[] }>;
        } else {
          const parsed = readQuestionJson(task.pendingQuestions);
          if (!parsed.readable || parsed.value === null) unreadableQuestions = true;
          else questions = parsed.value;
        }
      } catch (err) {
        if (input.answerId === null) throw err;
        unreadableQuestions = true;
      }
    }
    const answerLines = input.answers.map((answer) => {
      const question = questions[answer.index];
      if (!question) return unreadableQuestions && typeof answer.value === 'string' ? `A: ${answer.value}` : null;
      const answerText = question.type === 'select' && typeof answer.value === 'number' && question.options
        ? question.options[answer.value] ?? String(answer.value)
        : String(answer.value);
      return `Q: ${question.text}\nA: ${answerText}`;
    }).filter(Boolean);
    let followUpComment = answerLines.length > 0
      ? `Here are the answers to your questions:\n\n${answerLines.join('\n\n')}\n\nPlease continue with the task based on these answers.`
      : 'User confirmed. Continue with the task.';
    if (input.additionalComment) followUpComment += `\n\nAdditional instructions from the user:\n${input.additionalComment}`;
    let didStart = false;
    await new Promise<void>((resolve, reject) => {
      executeTaskUseCase.followUp(unitId, input.taskId, followUpComment, {
        answersQuestion: true,
        expected: { run, statuses: ['waiting_input', 'review'], pendingQuestions: task.pendingQuestions },
        transition: (current, currentRun) => {
          const content = { status: 'answers_submitted', answers: input.answers };
          const isCurrent = taskRepo.recordDecisionTransition(currentRun, {
            decisionAnswerId: input.answerId, pendingQuestions: null, status: 'in_progress', currentPhase: current.currentPhase,
          }, unitId, content);
          if (isCurrent) emitCommittedLog(executeTaskUseCase.events, currentRun, unitId, 'status_change', content);
        },
        onStarted: () => { didStart = true; resolve(); },
      }).then(() => { if (!didStart) reject(new Error('The answer follow-up ended before it started')); }, (err: unknown) => {
        if (didStart) {
          failAsyncTaskOperation({ taskRepo, logRepo, events: executeTaskUseCase.events, log: deps.log }, run, unitId, 'answer_followup', err, 'answer follow-up failed');
          return;
        }
        reject(err);
      });
    });
    return ok();
  } catch (err) {
    const result = refusal(err);
    if (result) return result;
    throw err;
  }
}
