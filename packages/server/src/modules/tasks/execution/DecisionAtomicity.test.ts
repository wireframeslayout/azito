import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../shared/db/Database';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';
import { SqliteTaskRepository } from '../SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../tokens/SqliteTaskTokenRepository';
import { runDecisionSource } from '../../held-answers/sources/runDecisionSource';

function createTask(db: ReturnType<typeof openDatabase>, repo: SqliteTaskRepository): number {
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'p', 'p', 'main')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (2, 'u')").run();
  return repo.create({
    projectId: 1, unitId: 2, serverName: 'local', title: 'decision', description: null,
    status: 'open', currentPhase: 'implementing', selfReviewCount: 0, priority: 0, tmuxWindow: null,
    selfReviewMaxAttempts: null, requirePlanApproval: true, source: 'local', sourceRef: null,
    worktreePath: null, worktreeBranch: null, baseBranch: 'main', targetBranch: null, skipPr: false,
    workingDirectory: null, branch: null, planMarkdown: null, pendingQuestions: null, changedFiles: null,
    summaryJson: null, prUrl: null, agentSessionId: null, reviewSubagent: null, implementSubagent: null,
    sleepAfterPush: null, inputTrust: 'trusted', executionApprovedFingerprintHash: null,
    pendingOperation: null, pendingOperationWindowId: null, pendingOperationPriorStatus: null,
    pendingFollowUpBody: null, pendingFollowUpPhases: null, createdByKind: 'operator', createdById: null,
    createdViaGeneration: null,
  });
}

describe('decision state writes survive a crash snapshot', () => {
  it.each([
    ['question answer', 'waiting_input', 'in_progress', 'implementing', JSON.stringify([{ text: 'question', type: 'text' }]), null],
    ['plan approval', 'phase_review', 'running', 'implementing', null, 'plan'],
  ] as const)('%s is one durable state for the same answer ID', async (_name, waiting, next, phase, questions, plan) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-decision-atomic-'));
    const originalPath = path.join(root, 'before.db');
    const snapshotPath = path.join(root, 'after.db');
    const secretFileGuard = createSecretFileGuard(process.platform, process.env);
    const db = openDatabase(originalPath, { secretFileGuard });
    try {
      const repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
      const taskId = createTask(db, repo);
      const run = repo.currentRun(taskId);
      repo.updateRun(run, { status: waiting, currentPhase: 'planning', pendingQuestions: questions, planMarkdown: plan });

      const update = {
        decisionAnswerId: 'same-answer', status: next, currentPhase: phase,
        pendingQuestions: null, ...(plan === null ? {} : { planMarkdown: `${plan}\n\n### 追加指示\nship it` }),
      };
      repo.updateRun(run, update);
      fs.writeFileSync(snapshotPath, db.serialize());

      const reopened = openDatabase(snapshotPath, { secretFileGuard });
      try {
        const persisted = reopened.prepare('SELECT status, current_phase, pending_questions, plan_markdown, decision_answer_id FROM runs WHERE id = ?').get(run.runId);
        expect(persisted).toMatchObject({
          status: next, current_phase: phase, pending_questions: null, decision_answer_id: 'same-answer',
          ...(plan === null ? {} : { plan_markdown: `${plan}\n\n### 追加指示\nship it` }),
        });
        const resumedRepo = new SqliteTaskRepository(reopened, new SqliteTaskTokenRepository(reopened));
        const resume = runDecisionSource({
          db: reopened, taskRepo: resumedRepo, unitRepo: {} as never, projectRepo: {} as never,
          projectServerRepo: {} as never, serverRepo: {} as never, logRepo: {} as never,
          executeTaskUseCase: { enforceExecutionGate: vi.fn(), followUp: vi.fn(), resumeStateMachine: vi.fn(), events: { emit: vi.fn() } } as never,
          warn: vi.fn(),
        });
        const answer = plan === null
          ? { action: 'answer' as const, answers: [{ index: 0, value: 'answer' }] }
          : { action: 'approve' as const };
        await expect(resume.answer(String(run.runId), { rev: 'before-crash', answerId: 'same-answer', answer })).resolves.toBeUndefined();
      } finally {
        reopened.close();
      }
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
