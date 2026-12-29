import { describe, expect, it, vi } from 'vitest';
import { decidePlan } from './PlanDecision';
import type { Task } from '../Task';
import type { RunRef } from '../../runs/Run';

const task: Task = {
  id: 1, projectId: 2, unitId: 3, serverName: 'local', title: 'task', description: '', status: 'phase_review',
  runEngine: 'legacy', runStarted: true, currentPhase: 'planning', selfReviewCount: 0, priority: 0, tmuxWindow: 'w',
  selfReviewMaxAttempts: null, requirePlanApproval: true, source: 'local', sourceRef: null, worktreePath: null,
  worktreeBranch: null, baseBranch: null, targetBranch: null, skipPr: false, workingDirectory: null, branch: null,
  planMarkdown: 'plan', pendingQuestions: null, changedFiles: null, summaryJson: null, prUrl: null, agentSessionId: null,
  inputTrust: 'trusted', executionApprovedFingerprintHash: null, pendingOperation: null, pendingOperationWindowId: null,
  pendingOperationPriorStatus: null, pendingFollowUpBody: null, pendingFollowUpPhases: null, sleepAfterPush: null,
  createdByKind: 'operator', createdById: null, createdViaGeneration: null, createdAt: 'now', updatedAt: 'now',
};
const run: RunRef = { taskId: 1, runId: 8 };

function setup() {
  const taskRepo = {
    findById: vi.fn(() => task), continueRun: vi.fn(() => run), recordDecisionTransition: vi.fn(() => true), updateStatus: vi.fn(),
    rejectPlanWithLog: vi.fn(() => true),
  };
  const executeTaskUseCase = {
    enforceExecutionGate: vi.fn(), events: { emit: vi.fn() },
    resumeStateMachine: vi.fn((_unit: number, _run: RunRef, opts: { transition?: (t: Task, r: RunRef) => void; onStarted?: (t: Task, r: RunRef) => void }) => {
      opts.transition?.(task, run); opts.onStarted?.(task, run); return Promise.resolve();
    }),
    followUp: vi.fn(),
  };
  const logRepo = { append: vi.fn() };
  return {
    taskRepo, executeTaskUseCase, logRepo,
    deps: {
      taskRepo, unitRepo: { findById: vi.fn(() => ({ id: 3 })) }, projectServerRepo: { findByProject: vi.fn(() => []) },
      serverRepo: { findByName: vi.fn(() => ({ name: 'local' })) }, logRepo,
      executeTaskUseCase, log: { error: vi.fn() },
    } as never,
  };
}

describe('decidePlan', () => {
  it('writes the answer id, plan feedback, status and phase together', async () => {
    const fx = setup();
    await expect(decidePlan(fx.deps, { unitId: 3, taskId: 1, approved: true, feedback: 'ship it', answerId: 'answer-1' })).resolves.toEqual({ status: 200, body: { ok: true } });
    expect(fx.taskRepo.recordDecisionTransition).toHaveBeenCalledTimes(1);
    expect(fx.taskRepo.recordDecisionTransition).toHaveBeenCalledWith(run, {
      decisionAnswerId: 'answer-1', status: 'running', currentPhase: 'implementing', planMarkdown: 'plan\n\n### 追加指示\nship it',
    }, 3, { status: 'plan_approved', feedback: 'ship it' });
    expect(fx.taskRepo.updateStatus).not.toHaveBeenCalled();
  });

  it('rejects without a resume and records the id before failing the task', async () => {
    const fx = setup();
    await decidePlan(fx.deps, { unitId: 3, taskId: 1, approved: false, answerId: 'answer-2' });
    expect(fx.taskRepo.rejectPlanWithLog).toHaveBeenCalledWith(run, 'plan', 'answer-2', 3);
    expect(fx.executeTaskUseCase.resumeStateMachine).not.toHaveBeenCalled();
  });

  it('does not record feedback when the execution gate throws an unexpected error', async () => {
    const fx = setup();
    fx.executeTaskUseCase.enforceExecutionGate.mockImplementation(() => { throw new Error('gate failed'); });
    await expect(decidePlan(fx.deps, { unitId: 3, taskId: 1, approved: true, feedback: 'private feedback', answerId: null }))
      .rejects.toThrow('gate failed');
    expect(fx.logRepo.append).not.toHaveBeenCalled();
    expect(fx.taskRepo.recordDecisionTransition).not.toHaveBeenCalled();
  });
});
