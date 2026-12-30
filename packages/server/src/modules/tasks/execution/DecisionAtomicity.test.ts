import { EventEmitter } from 'node:events';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../shared/db/Database';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';
import { SqliteExecutionLogRepository } from '../SqliteExecutionLogRepository';
import { SqliteTaskRepository } from '../SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../tokens/SqliteTaskTokenRepository';
import { runDecisionSource } from '../../held-answers/sources/runDecisionSource';
import type { RunRef } from '../../runs/Run';
import type { Task } from '../Task';

type Action =
  | { action: 'approve'; comment?: string }
  | { action: 'revise'; comment: string }
  | { action: 'reject' }
  | { action: 'answer'; answers: Array<{ index: number; value: string | number }> };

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

function setupDecision(db: ReturnType<typeof openDatabase>, mode: 'plan' | 'question') {
  const taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  const taskId = createTask(db, taskRepo);
  const run = taskRepo.currentRun(taskId);
  taskRepo.updateRun(run, mode === 'plan'
    ? { status: 'phase_review', currentPhase: 'planning', planMarkdown: 'plan body' }
    : { status: 'waiting_input', currentPhase: 'implementing', pendingQuestions: JSON.stringify([{ text: 'Choose', type: 'text' }]) });
  db.prepare("UPDATE runs SET started_at = datetime('now') WHERE id = ?").run(run.runId);
  const events = new EventEmitter();
  const starts = { count: 0, prompts: [] as string[] };
  const commitObservations: Array<{ status: string; logCount: number }> = [];
  events.on('log', (entry: { taskId: number; type: string }) => {
    if (entry.type !== 'status_change') return;
    const state = db.prepare('SELECT status FROM runs WHERE id = ?').get(run.runId) as { status: string };
    const logs = db.prepare("SELECT count(*) AS count FROM execution_log WHERE run_id = ? AND type = 'status_change'").get(run.runId) as { count: number };
    commitObservations.push({ status: state.status, logCount: logs.count });
  });
  const begin = (body?: string, options?: { transition?: (task: Task, run: RunRef) => void; onStarted?: (task: Task) => void }): Promise<void> => {
    const current = taskRepo.findByRun(run);
    if (!current) throw new Error('task missing in transition fixture');
    options?.transition?.(current, run);
    starts.count++;
    if (body !== undefined) starts.prompts.push(body);
    options?.onStarted?.(taskRepo.findByRun(run) ?? current);
    return Promise.resolve();
  };
  const executeTaskUseCase = {
    enforceExecutionGate: vi.fn(), events,
    followUp: vi.fn((_unit: number, _taskId: number, body: string, options: Parameters<typeof begin>[1]) => begin(body, options)),
    resumeStateMachine: vi.fn((_unit: number, _run: RunRef, options: Parameters<typeof begin>[1]) => begin(undefined, options)),
  };
  const source = runDecisionSource({
    db, taskRepo, unitRepo: { findById: () => ({ id: 2 }) } as never,
    projectRepo: { findById: () => ({ id: 1, defaultUnitId: 2 }) } as never,
    projectServerRepo: { findByProject: () => [] } as never,
    serverRepo: { findByName: () => ({ name: 'local' }) } as never,
    logRepo: new SqliteExecutionLogRepository(db), executeTaskUseCase: executeTaskUseCase as never,
    warn: vi.fn(),
  });
  return { source, taskRepo, run, starts, executeTaskUseCase, commitObservations };
}

async function deliver(db: ReturnType<typeof openDatabase>, mode: 'plan' | 'question', action: Action, snapshotPath?: string) {
  const setup = setupDecision(db, mode);
  const item = setup.source.list()[0];
  if (!item) throw new Error('decision was not listed');
  await setup.source.answer(item.itemId, { rev: item.rev, answer: action, answerId: 'same-answer', actor: OPERATOR_PRINCIPAL });
  if (snapshotPath) fs.writeFileSync(snapshotPath, db.serialize());
  return setup;
}

afterEach(() => { vi.restoreAllMocks(); });

/** What a hub cut off right after each commit would leave: the file as of every statement that ends outside a transaction. */
function snapshotsOfCommits(db: ReturnType<typeof openDatabase>): Buffer[] {
  const taken: Buffer[] = [];
  const take = (): void => {
    if (db.inTransaction) return;
    const now = db.serialize();
    if (!taken.at(-1)?.equals(now)) taken.push(now);
  };
  const prototype = Object.getPrototypeOf(db.prepare('SELECT 1')) as { run: (...args: unknown[]) => unknown };
  const { run } = prototype;
  vi.spyOn(prototype, 'run').mockImplementation(function (this: unknown, ...args: unknown[]) {
    const result = run.apply(this, args);
    take();
    return result;
  });
  const transaction = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementation(((work: (...args: unknown[]) => unknown) => {
    const wrapped = transaction(work);
    return (...args: unknown[]) => {
      const result = wrapped(...args);
      take();
      return result;
    };
  }) as never);
  return taken;
}

describe('decision state and execution log are atomic', () => {
  it.each([
    { name: 'approval', mode: 'plan' as const, action: { action: 'approve' } as Action, starts: 1, status: 'running', phase: 'implementing', plan: 'plan body' },
    { name: 'approval with instructions', mode: 'plan' as const, action: { action: 'approve', comment: 'keep the note' } as Action, starts: 1, status: 'running', phase: 'implementing', plan: 'plan body\n\n### 追加指示\nkeep the note' },
    { name: 'revision request', mode: 'plan' as const, action: { action: 'revise', comment: 'please add tests' } as Action, starts: 1, status: 'running', phase: 'planning', plan: 'plan body' },
    { name: 'rejection', mode: 'plan' as const, action: { action: 'reject' } as Action, starts: 0, status: 'failed', phase: 'planning', plan: 'plan body' },
    { name: 'question answer', mode: 'question' as const, action: { action: 'answer', answers: [{ index: 0, value: 'ship it' }] } as Action, starts: 1, status: 'in_progress', phase: 'implementing', plan: null },
  ])('$name persists one consistent snapshot and replay with the same ID does not start again', async ({ mode, action, starts, status, phase, plan }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-decision-atomic-'));
    const originalPath = path.join(root, 'before.db');
    const snapshotPath = path.join(root, 'after.db');
    const secretFileGuard = createSecretFileGuard(process.platform, process.env);
    const db = openDatabase(originalPath, { secretFileGuard });
    try {
      const completed = await deliver(db, mode, action, snapshotPath);
      expect(completed.starts.count).toBe(starts);
      const persistedLog = completed.taskRepo.findById(completed.run.taskId);
      expect(persistedLog?.status).toBe(status);
      const persisted = db.prepare('SELECT current_phase, pending_questions, plan_markdown, decision_answer_id FROM runs WHERE id = ?').get(completed.run.runId) as Record<string, unknown>;
      expect(persisted).toMatchObject({ current_phase: phase, plan_markdown: plan, decision_answer_id: 'same-answer' });
      expect(persisted.pending_questions).toBeNull();
      const logs = new SqliteExecutionLogRepository(db).findByRun(completed.run);
      expect(logs.map((entry) => JSON.parse(entry.content))).toContainEqual(expect.objectContaining({
        status: mode === 'question' ? 'answers_submitted' : action.action === 'approve' ? 'plan_approved' : action.action === 'revise' ? 'plan_changes_requested' : 'plan_rejected',
      }));
      if (action.action === 'revise') expect(logs.map((entry) => entry.content).join('\n')).toContain('please add tests');
      if (mode === 'question') expect(completed.starts.prompts[0]).toContain('Q: Choose\nA: ship it');
      expect(completed.commitObservations).toHaveLength(1);
      expect(completed.commitObservations[0].status).toBe(status);
      expect(completed.commitObservations[0].logCount).toBe(1);

      const reopened = openDatabase(snapshotPath, { secretFileGuard });
      try {
        const replay = setupDecisionForExistingRun(reopened, completed.run, mode);
        await replay.source.answer(String(completed.run.runId), {
          rev: 'snapshot revision is intentionally stale', answer: action, answerId: 'same-answer', actor: OPERATOR_PRINCIPAL,
        });
        expect(replay.starts.count).toBe(0);
      } finally {
        reopened.close();
      }
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    { name: 'approval', mode: 'plan' as const, action: { action: 'approve' } as Action, starts: 1 },
    { name: 'approval with instructions', mode: 'plan' as const, action: { action: 'approve', comment: 'keep the note' } as Action, starts: 1 },
    { name: 'revision request', mode: 'plan' as const, action: { action: 'revise', comment: 'please add tests' } as Action, starts: 1 },
    { name: 'rejection', mode: 'plan' as const, action: { action: 'reject' } as Action, starts: 0 },
    { name: 'question answer', mode: 'question' as const, action: { action: 'answer', answers: [{ index: 0, value: 'ship it' }] } as Action, starts: 1 },
  ])('$name is either not written at all or written with its log, wherever the hub is cut off', async ({ mode, action, starts }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-decision-cut-'));
    const secretFileGuard = createSecretFileGuard(process.platform, process.env);
    const db = openDatabase(path.join(root, 'before.db'), { secretFileGuard });
    try {
      const setup = setupDecision(db, mode);
      const item = setup.source.list()[0]!;
      const committed = snapshotsOfCommits(db);
      await setup.source.answer(item.itemId, { rev: item.rev, answer: action, answerId: 'same-answer', actor: OPERATOR_PRINCIPAL });
      expect(committed.length).toBeGreaterThan(0);
      for (const [index, bytes] of committed.entries()) {
        const file = path.join(root, `cut-${index}.db`);
        fs.writeFileSync(file, bytes);
        const reopened = openDatabase(file, { secretFileGuard });
        try {
          const row = reopened.prepare('SELECT status, decision_answer_id AS answerId FROM runs WHERE id = ?').get(setup.run.runId) as { status: string; answerId: string | null };
          const logs = (reopened.prepare("SELECT content FROM execution_log WHERE run_id = ? AND type = 'status_change'").all(setup.run.runId) as { content: string }[]).map((entry) => entry.content);
          const written = row.answerId === 'same-answer';
          expect(logs).toHaveLength(written ? 1 : 0);
          expect(row.status === (mode === 'plan' ? 'phase_review' : 'waiting_input')).toBe(!written);
          if (written && action.action === 'revise') expect(logs[0]).toContain('please add tests');
          if (written && action.action === 'answer') expect(logs[0]).toContain('ship it');
          // The same ID again: begun once more only where nothing was written.
          const replay = setupDecisionForExistingRun(reopened, setup.run, mode);
          if (written) {
            await replay.source.answer(item.itemId, { rev: item.rev, answer: action, answerId: 'same-answer', actor: OPERATOR_PRINCIPAL });
            expect(replay.starts.count).toBe(0);
          } else {
            expect(replay.source.list().map(({ itemId, rev }) => ({ itemId, rev }))).toEqual([{ itemId: item.itemId, rev: item.rev }]);
          }
        } finally {
          reopened.close();
        }
      }
      expect(setup.starts.count).toBe(starts);
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rolls back state when writing the decision log fails and keeps revision text', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-decision-log-fail-'));
    const db = openDatabase(path.join(root, 'before.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
    try {
      const setup = setupDecision(db, 'plan');
      db.exec("CREATE TRIGGER fail_status_log BEFORE INSERT ON execution_log WHEN NEW.type = 'status_change' BEGIN SELECT RAISE(ABORT, 'forced log failure'); END");
      const item = setup.source.list()[0]!;
      await expect(setup.source.answer(item.itemId, {
        rev: item.rev, answer: { action: 'revise', comment: 'keep this request' }, answerId: 'failed-answer', actor: OPERATOR_PRINCIPAL,
      })).rejects.toThrow('forced log failure');
      expect(setup.taskRepo.findById(setup.run.taskId)).toMatchObject({ status: 'phase_review', planMarkdown: 'plan body' });
      const row = db.prepare('SELECT decision_answer_id, current_phase FROM runs WHERE id = ?').get(setup.run.runId) as Record<string, unknown>;
      expect(row).toMatchObject({ decision_answer_id: null, current_phase: 'planning' });
      expect(setup.starts.count).toBe(0);
      const comments = new SqliteExecutionLogRepository(db).findByRun(setup.run).filter((entry) => entry.type === 'user_comment');
      expect(comments.map((entry) => entry.content).join('\n')).toContain('keep this request');
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

function setupDecisionForExistingRun(db: ReturnType<typeof openDatabase>, run: RunRef, mode: 'plan' | 'question') {
  const taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  const events = new EventEmitter();
  const starts = { count: 0, prompts: [] as string[] };
  const executeTaskUseCase = {
    enforceExecutionGate: vi.fn(), events,
    followUp: vi.fn(() => { starts.count++; return Promise.resolve(); }),
    resumeStateMachine: vi.fn(() => { starts.count++; return Promise.resolve(); }),
  };
  const source = runDecisionSource({
    db, taskRepo, unitRepo: { findById: () => ({ id: 2 }) } as never,
    projectRepo: { findById: () => ({ id: 1, defaultUnitId: 2 }) } as never,
    projectServerRepo: { findByProject: () => [] } as never,
    serverRepo: { findByName: () => ({ name: 'local' }) } as never,
    logRepo: new SqliteExecutionLogRepository(db), executeTaskUseCase: executeTaskUseCase as never,
    warn: vi.fn(),
  });
  return { source, starts, run, mode };
}
