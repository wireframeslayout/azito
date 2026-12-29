import type { ITaskDecisionRepository, ITaskRepository } from '../Task';
import type { IUnitRepository } from '../../units/Unit';
import type { IExecutionLogRepository } from '../ExecutionLog';
import type { ExecuteTaskUseCase } from './ExecuteTaskUseCase';
import type { IProjectServerRepository } from '../../projects/ProjectServer';
import type { IServerRepository } from '../../servers/Server';
import type { FailureLogger } from './AppendLog';
import { appendLogAndEmit, emitCommittedLog, failAsyncTaskOperation } from './AppendLog';
import { OutdatedStartError } from './OutdatedStartError';
import { RunReplacedError } from '../../../shared/runReplaced';
import { TaskNotFoundError } from './TaskNotFoundError';
import { ThreadError } from '../../threads/Thread';
import { ExecutionGateDeniedError, ExecutionGatePendingApprovalError } from './ExecutionGate';
import { resolveTaskServerName } from './TaskExecutionEnv';
import { RunEngineUnsupportedError } from '../../runs/runEngine';

export interface PlanDecisionDeps {
  taskRepo: Pick<ITaskRepository, 'findById' | 'continueRun' | 'updateStatus'> & ITaskDecisionRepository;
  unitRepo: Pick<IUnitRepository, 'findById'>;
  projectServerRepo: IProjectServerRepository;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  logRepo: IExecutionLogRepository;
  executeTaskUseCase: Pick<ExecuteTaskUseCase, 'enforceExecutionGate' | 'followUp' | 'resumeStateMachine' | 'events'>;
  log: FailureLogger;
}

export type PlanDecisionInput = { unitId: number; taskId: number; approved: boolean; feedback?: string; answerId: string | null };
export type DecisionResult = { status: number; body: Record<string, unknown> };
const ok = (): DecisionResult => ({ status: 200, body: { ok: true } });

function refusal(err: unknown): DecisionResult | null {
  if (err instanceof OutdatedStartError || err instanceof RunReplacedError) return { status: 409, body: { error: err.message, code: 'plan_outdated' } };
  if (err instanceof ThreadError) return { status: 409, body: { error: err.message, code: err.code } };
  if (err instanceof TaskNotFoundError) return { status: 404, body: { error: 'Task not found' } };
  if (err instanceof ExecutionGatePendingApprovalError) return { status: 409, body: { error: 'execution_pending_approval', message: err.message } };
  if (err instanceof ExecutionGateDeniedError) return { status: 403, body: { error: 'execution_denied', message: err.message } };
  if (err instanceof RunEngineUnsupportedError) return { status: 409, body: { error: err.message, code: 'run_engine_unsupported' } };
  return null;
}

function started<T>(work: (resolve: () => void, reject: (err: unknown) => void) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => work(resolve, reject));
}

export async function decidePlan(deps: PlanDecisionDeps, input: PlanDecisionInput): Promise<DecisionResult> {
  const { taskRepo, executeTaskUseCase, logRepo } = deps;
  const task = taskRepo.findById(input.taskId);
  if (!task) return { status: 400, body: { error: 'Task is not in phase_review state' } };
  if (task.status !== 'phase_review') return { status: 400, body: { error: 'Task is not in phase_review state' } };
  if (task.runEngine === 'steps') return { status: 409, body: { error: new RunEngineUnsupportedError(task.id, task.runEngine).message, code: 'run_engine_unsupported' } };
  if (!deps.unitRepo.findById(input.unitId)) return { status: 404, body: { error: 'Unit not found' } };
  const serverName = resolveTaskServerName(task, deps.projectServerRepo);
  const server = serverName ? deps.serverRepo.findByName(serverName) : null;
  if (!server) return { status: 404, body: { error: 'Server not found' } };
  const run = taskRepo.continueRun(input.taskId);
  const fail = (op: string, err: unknown) => failAsyncTaskOperation({ taskRepo, logRepo, events: executeTaskUseCase.events, log: deps.log }, run, input.unitId, op, err, `approve-plan ${op} failed`);
  if (input.approved || input.feedback) {
    try {
      executeTaskUseCase.enforceExecutionGate(task, input.unitId, { operation: 'resume_await_plan_review', run });
    } catch (err) {
      const result = refusal(err);
      if (result) return result;
      throw err;
    }
  }
  try {
    if (!input.approved && !input.feedback) {
      const rejected = taskRepo.rejectPlanWithLog(run, task.planMarkdown, input.answerId, input.unitId);
      if (!rejected) {
        const current = taskRepo.findById(input.taskId);
        if (!current) return { status: 404, body: { error: 'Task not found' } };
        if (current.status !== 'phase_review') return { status: 409, body: { error: 'The plan decision was already taken', code: 'already_answered' } };
        return { status: 409, body: { error: 'The plan changed before the decision was taken', code: 'plan_outdated' } };
      }
      if (rejected) emitCommittedLog(executeTaskUseCase.events, run, input.unitId, 'status_change', { status: 'plan_rejected' });
      return ok();
    }
    if (!input.approved) {
      let didStart = false;
      await started((resolve, reject) => {
        executeTaskUseCase.followUp(input.unitId, input.taskId, input.feedback!, {
          expected: { run, statuses: ['phase_review'], planMarkdown: task.planMarkdown },
          transition: (_current, currentRun) => {
            const content = { status: 'plan_changes_requested', feedback: input.feedback };
            if (taskRepo.recordDecisionTransition(currentRun, { decisionAnswerId: input.answerId, status: 'running', currentPhase: 'planning' }, input.unitId, content)) {
              emitCommittedLog(executeTaskUseCase.events, currentRun, input.unitId, 'status_change', content);
            }
          },
          onStarted: () => { didStart = true; resolve(); },
        }).then(() => { if (!didStart) reject(new Error('The plan follow-up ended before it started')); }, (err: unknown) => {
          if (didStart) { fail('follow-up', err); return; }
          reject(err);
        });
      });
      return ok();
    }
    let didStart = false;
    await started((resolve, reject) => {
      executeTaskUseCase.resumeStateMachine(input.unitId, run, {
        expected: { run, statuses: ['phase_review'], planMarkdown: task.planMarkdown },
        transition: (currentTask, currentRun) => {
          const update: { decisionAnswerId: string | null; status: 'running'; currentPhase: string; planMarkdown?: string } = {
            decisionAnswerId: input.answerId, status: 'running', currentPhase: 'implementing',
          };
          if (input.feedback) {
            const currentPlan = currentTask.planMarkdown || '';
            const section = '\n\n### 追加指示\n' + input.feedback;
            if (input.answerId === null || !currentPlan.endsWith(section)) update.planMarkdown = currentPlan + section;
          }
          const content = { status: 'plan_approved', feedback: input.feedback || undefined };
          if (taskRepo.recordDecisionTransition(currentRun, update, input.unitId, content)) {
            emitCommittedLog(executeTaskUseCase.events, currentRun, input.unitId, 'status_change', content);
          }
        },
        onStarted: () => { didStart = true; resolve(); },
      }).then(() => { if (!didStart) reject(new Error('The plan resume ended before it started')); }, (err: unknown) => {
        if (didStart) { fail('resume', err); return; }
        reject(err);
      });
    });
    return ok();
  } catch (err) {
    const result = refusal(err);
    if (result) return result;
    if (input.feedback) appendLogAndEmit(logRepo, executeTaskUseCase.events, run, input.unitId, 'user_comment', { text: input.feedback });
    throw err;
  }
}
