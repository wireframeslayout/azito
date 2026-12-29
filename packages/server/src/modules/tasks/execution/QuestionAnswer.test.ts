import { describe, expect, it, vi } from 'vitest';
import { answerQuestions } from './QuestionAnswer';
import type { Task } from '../Task';
import type { RunRef } from '../../runs/Run';

const task: Task = {
  id: 1, projectId: 2, unitId: 3, serverName: 'local', title: 'task', description: '', status: 'waiting_input',
  runEngine: 'legacy', runStarted: true, currentPhase: 'implementing', selfReviewCount: 0, priority: 0, tmuxWindow: 'w',
  selfReviewMaxAttempts: null, requirePlanApproval: true, source: 'local', sourceRef: null, worktreePath: null,
  worktreeBranch: null, baseBranch: null, targetBranch: null, skipPr: false, workingDirectory: null, branch: null,
  planMarkdown: null, pendingQuestions: JSON.stringify([{ text: 'Pick', type: 'select', options: ['A', 'B'] }]),
  changedFiles: null, summaryJson: null, prUrl: null, agentSessionId: null, inputTrust: 'trusted',
  executionApprovedFingerprintHash: null, pendingOperation: null, pendingOperationWindowId: null, pendingOperationPriorStatus: null,
  pendingFollowUpBody: null, pendingFollowUpPhases: null, sleepAfterPush: null, createdByKind: 'operator', createdById: null,
  createdViaGeneration: null, createdAt: 'now', updatedAt: 'now',
};
const run: RunRef = { taskId: 1, runId: 8 };

describe('answerQuestions', () => {
  it('persists the id with clearing questions in the transition', async () => {
    const taskRepo = { findById: vi.fn(() => task), continueRun: vi.fn(() => run), recordDecisionTransition: vi.fn(() => true), updateStatus: vi.fn() };
    const executeTaskUseCase = {
      enforceExecutionGate: vi.fn(), events: { emit: vi.fn() },
      followUp: vi.fn((_unit: number, _id: number, _comment: string, opts: { transition?: (t: Task, r: RunRef) => void; onStarted?: () => void }) => {
        opts.transition?.(task, run); opts.onStarted?.(); return Promise.resolve();
      }),
    };
    const deps = {
      taskRepo, unitRepo: { findById: vi.fn(() => ({ id: 3 })) }, projectRepo: { findById: vi.fn(() => ({ defaultUnitId: 3 })) },
      projectServerRepo: { findByProject: vi.fn(() => []) }, serverRepo: { findByName: vi.fn(() => ({ name: 'local' })) },
      logRepo: { append: vi.fn() }, executeTaskUseCase, log: { error: vi.fn() },
    } as never;
    await expect(answerQuestions(deps, { taskId: 1, answers: [{ index: 0, value: 1 }], answerId: 'answer-1' })).resolves.toEqual({ status: 200, body: { ok: true } });
    expect(taskRepo.recordDecisionTransition).toHaveBeenCalledTimes(1);
    expect(taskRepo.recordDecisionTransition).toHaveBeenCalledWith(run, {
      decisionAnswerId: 'answer-1', pendingQuestions: null, status: 'in_progress', currentPhase: 'implementing',
    }, 3, { status: 'answers_submitted', answers: [{ index: 0, value: 1 }] });
    expect(taskRepo.updateStatus).not.toHaveBeenCalled();
  });

  it('lets a legacy route answer a question without a type after parsing JSON only', async () => {
    const legacyTask = { ...task, pendingQuestions: JSON.stringify([{ text: 'Choose' }]) };
    const taskRepo = { findById: vi.fn(() => legacyTask), continueRun: vi.fn(() => run), recordDecisionTransition: vi.fn(() => true), updateStatus: vi.fn() };
    const executeTaskUseCase = {
      enforceExecutionGate: vi.fn(), events: { emit: vi.fn() },
      followUp: vi.fn((_unit: number, _id: number, comment: string, opts: { transition?: (t: Task, r: RunRef) => void; onStarted?: () => void }) => {
        expect(comment).toContain('Q: Choose\nA: free text');
        opts.transition?.(legacyTask, run); opts.onStarted?.(); return Promise.resolve();
      }),
    };
    const deps = {
      taskRepo, unitRepo: { findById: vi.fn(() => ({ id: 3 })) }, projectRepo: { findById: vi.fn(() => ({ defaultUnitId: 3 })) },
      projectServerRepo: { findByProject: vi.fn(() => []) }, serverRepo: { findByName: vi.fn(() => ({ name: 'local' })) },
      logRepo: { append: vi.fn() }, executeTaskUseCase, log: { error: vi.fn() },
    } as never;
    await expect(answerQuestions(deps, { taskId: 1, answers: [{ index: 0, value: 'free text' }], answerId: null }))
      .resolves.toEqual({ status: 200, body: { ok: true } });
  });
});
