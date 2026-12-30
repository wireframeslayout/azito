import { EventEmitter } from 'node:events';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { runDecisionSource } from './runDecisionSource';

type TestRow = {
  runId: number; taskId: number; projectId: number | null; unitId: number | null; status: string; engine: string;
  currentPhase: string | null; planMarkdown: string | null; pendingQuestions: string | null; worktreeBranch: string | null;
  branch: string | null; serverName: string | null; createdAt: string; archivedAt: string | null; latest: number; decisionAnswerId: string | null;
};

const row = (overrides: Partial<TestRow> = {}): TestRow => ({
  runId: 8, taskId: 1, projectId: 1, unitId: 3, status: 'waiting_input', engine: 'legacy', currentPhase: 'implementing',
  planMarkdown: null, pendingQuestions: JSON.stringify([{ text: 'Pick a color', type: 'select', options: ['red', 'blue'] }]),
  worktreeBranch: 'feature', branch: null, serverName: 'local', createdAt: '2026-01-01', archivedAt: null, latest: 1,
  decisionAnswerId: null, ...overrides,
});

let db: SqliteDatabase;
beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'p', 'p', 'main')").run();
});
afterEach(() => db.close());

function source(rows: TestRow[], one: TestRow | undefined = rows[0]) {
  const all = [...rows];
  if (one && !all.some((candidate) => candidate.runId === one.runId)) all.push(one);
  const tasks = new Map<number, number>();
  const threads = new SqliteThreadRepository(db);
  for (const item of all) {
    if (!tasks.has(item.taskId)) {
      const thread = threads.create({ title: `task-${item.taskId}`, projectId: 1 });
      tasks.set(item.taskId, thread.id);
      if (item.archivedAt !== null) db.prepare('UPDATE tasks SET archived_at = ? WHERE id = ?').run(item.archivedAt, thread.id);
      db.prepare('UPDATE tasks SET branch = ? WHERE id = ?').run(item.branch, thread.id);
    }
    const taskId = tasks.get(item.taskId)!;
    db.prepare(`INSERT INTO runs
      (id, task_id, number, status, engine, started_at, created_at, unit_id, server_name, current_phase,
       plan_markdown, pending_questions, worktree_branch, decision_answer_id)
      VALUES (?, ?, ?, ?, ?, '2026-01-01', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(item.runId, taskId, item.runId, item.status, item.engine, item.createdAt, item.unitId, item.serverName,
        item.currentPhase, item.planMarkdown, item.pendingQuestions, item.worktreeBranch, item.decisionAnswerId);
  }
  const taskRepo = { findByRun: vi.fn(() => ({ id: 1, projectId: 1, unitId: 3, currentPhase: 'implementing', serverName: 'local' })) };
  const deps = {
    db, taskRepo, unitRepo: { findById: vi.fn() }, projectRepo: { findById: vi.fn() }, projectServerRepo: { findByProject: vi.fn(() => []) },
    serverRepo: { findByName: vi.fn() }, logRepo: { append: vi.fn() }, executeTaskUseCase: {}, warn: vi.fn(),
  } as never;
  return { waiting: runDecisionSource(deps), db, taskRepo };
}

describe('runDecisionSource', () => {
  it('lists only the latest, unarchived run and makes a single select question answerable in the list', () => {
    const fx = source([
      row(), row({ runId: 7, status: 'done', latest: 0 }), row({ runId: 9, taskId: 2, archivedAt: '2026-02-01' }),
    ]);
    const items = fx.waiting.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      source: 'run_decision', itemId: '8', kind: 'todo', open: true, irreversible: false,
      choices: [
        { label: 'red', answer: { action: 'answer', answers: [{ index: 0, value: 0 }] } },
        { label: 'blue', answer: { action: 'answer', answers: [{ index: 0, value: 1 }] } },
      ],
    });
  });

  it('keeps malformed question JSON visible with no choices and marks its detail unreadable', async () => {
    const fx = source([row({ pendingQuestions: '{broken' })]);
    expect(fx.waiting.list()[0].choices).toEqual([]);
    await expect(fx.waiting.detail('8')).resolves.toMatchObject({ questions: null, questionsReadable: false });
  });

  it('treats missing question type as free text and does not expose missing question text as a title', async () => {
    const fx = source([row({ pendingQuestions: JSON.stringify([{ text: 'Choose', options: ['one'] }]) })]);
    expect(fx.waiting.list()[0]).toMatchObject({ title: 'Choose', choices: [], commentable: null });
    await expect(fx.waiting.detail('8')).resolves.toMatchObject({ questions: [{ text: 'Choose', type: 'text' }], questionsReadable: true });
  });

  it('refuses an answer index outside the persisted question list', () => {
    const fx = source([row()]);
    expect(() => fx.waiting.check('8', { action: 'answer', answers: [{ index: 1, value: 'blue' }] }))
      .toThrow(expect.objectContaining({ code: 'invalid_answer' }));
  });

  it('does not include completed review runs with stale pending questions', () => {
    const fx = source([row({ status: 'review' })]);
    expect(fx.waiting.list()).toEqual([]);
    expect(() => fx.waiting.check('8', { action: 'answer', answers: [{ index: 0, value: 'red' }] })).toThrow();
  });

  it('does not expose a steps run even when its run id is read directly', async () => {
    const fx = source([], row({ engine: 'steps' }));
    expect(fx.waiting.read('8')).toBeNull();
    await expect(fx.waiting.detail('8')).resolves.toBeNull();
  });

  it('treats a redelivery of an already completed answer id as success', async () => {
    const fx = source([], row({ status: 'in_progress', decisionAnswerId: 'answer-1' }));
    await expect(fx.waiting.answer('8', {
      rev: 'old-revision', answerId: 'answer-1', actor: OPERATOR_PRINCIPAL, answer: { action: 'answer', answers: [{ index: 0, value: 'red' }] },
    })).resolves.toBeUndefined();
  });

  it('warns after a started decision fails without exposing the error message', async () => {
    const fx = source([row()]);
    const warn = vi.fn();
    const task = {
      id: 1, projectId: 1, unitId: 3, serverName: 'local', status: 'waiting_input', runEngine: 'legacy',
      pendingQuestions: JSON.stringify([{ text: 'Pick', type: 'text' }]), currentPhase: 'implementing',
    };
    const run = { taskId: 1, runId: 8 };
    const waiting = runDecisionSource({
      db: fx.db,
      taskRepo: {
        findByRun: () => task, findById: () => task, continueRun: () => run,
        updateRun: vi.fn(), updateStatus: vi.fn(),
      } as never,
      unitRepo: { findById: () => ({ id: 3 }) } as never,
      projectRepo: { findById: () => ({ defaultUnitId: 3 }) } as never,
      projectServerRepo: { findByProject: () => [] } as never,
      serverRepo: { findByName: () => ({ name: 'local' }) } as never,
      logRepo: { append: vi.fn() } as never,
      executeTaskUseCase: {
        enforceExecutionGate: vi.fn(), events: new EventEmitter(),
        followUp: vi.fn(async (_unitId, _taskId, _comment, options) => {
          options?.onStarted?.(task as never, run as never);
          throw new Error('private error text');
        }),
      } as never,
      warn,
    });
    const item = waiting.read('8')!;

    await waiting.answer('8', {
      rev: item.rev, answerId: 'answer-1', actor: OPERATOR_PRINCIPAL, answer: { action: 'answer', answers: [{ index: 0, value: 'yes' }] },
    });

    expect(warn).toHaveBeenCalledWith('[run-decision] run 8 failed after start (Error)');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('private error text');
  });

  it('returns changed when a held decision revision no longer matches', async () => {
    const fx = source([], row());
    await expect(fx.waiting.answer('8', {
      rev: 'old-revision', answerId: 'answer-1', actor: OPERATOR_PRINCIPAL, answer: { action: 'answer', answers: [{ index: 0, value: 'red' }] },
    })).rejects.toMatchObject({ code: 'changed' });
  });

  it('requires plan detail to be opened and separates rejection from revision', () => {
    const fx = source([row({ status: 'phase_review', currentPhase: 'review', planMarkdown: 'plan', pendingQuestions: null })]);
    const item = fx.waiting.list()[0];
    expect(item).toMatchObject({ title: 'review', titleKey: 'plan', openFirst: true, choices: [], commentable: null });
    expect(() => fx.waiting.check('8', { action: 'revise', comment: 'fix it' })).not.toThrow();
    expect(() => fx.waiting.check('8', { action: 'reject' })).not.toThrow();
  });
});
