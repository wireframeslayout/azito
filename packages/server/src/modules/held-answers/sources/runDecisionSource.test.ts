import { describe, expect, it, vi } from 'vitest';
import { runDecisionSource } from './runDecisionSource';

const row = (overrides: Record<string, unknown> = {}) => ({
  runId: 8, taskId: 1, projectId: 2, unitId: 3, status: 'waiting_input', engine: 'legacy', currentPhase: 'implementing',
  planMarkdown: null, pendingQuestions: JSON.stringify([{ text: 'Pick a color', type: 'select', options: ['red', 'blue'] }]),
  worktreeBranch: 'feature', branch: null, serverName: 'local', createdAt: '2026-01-01', archivedAt: null, latest: 1,
  decisionAnswerId: null, ...overrides,
});

function source(rows: ReturnType<typeof row>[], one = rows[0]) {
  const db = { prepare: vi.fn(() => ({ all: vi.fn(() => rows), get: vi.fn(() => one) })) };
  const taskRepo = { findByRun: vi.fn(() => ({ id: 1, projectId: 2, unitId: 3, currentPhase: 'implementing', serverName: 'local' })) };
  const deps = {
    db, taskRepo, unitRepo: { findById: vi.fn() }, projectRepo: { findById: vi.fn() }, projectServerRepo: { findByProject: vi.fn(() => []) },
    serverRepo: { findByName: vi.fn() }, logRepo: { append: vi.fn() }, executeTaskUseCase: {}, warn: vi.fn(),
  } as never;
  return { waiting: runDecisionSource(deps), db, taskRepo };
}

describe('runDecisionSource', () => {
  it('lists only the latest, unarchived run and makes a single select question answerable in the list', () => {
    const fx = source([
      row(), row({ runId: 7, latest: 0 }), row({ runId: 9, archivedAt: '2026-02-01' }),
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

  it('includes legacy review runs that still have pending questions', () => {
    const fx = source([row({ status: 'review' })]);
    expect(fx.waiting.list()).toMatchObject([{ itemId: '8', open: true, kind: 'todo' }]);
    expect(() => fx.waiting.check('8', { action: 'answer', answers: [{ index: 0, value: 'red' }] })).not.toThrow();
  });

  it('does not expose a steps run even when its run id is read directly', async () => {
    const fx = source([], row({ engine: 'steps' }));
    expect(fx.waiting.read('8')).toBeNull();
    await expect(fx.waiting.detail('8')).resolves.toBeNull();
  });

  it('treats a redelivery of an already completed answer id as success', async () => {
    const fx = source([], row({ status: 'in_progress', decisionAnswerId: 'answer-1' }));
    await expect(fx.waiting.answer('8', {
      rev: 'old-revision', answerId: 'answer-1', answer: { action: 'answer', answers: [{ index: 0, value: 'red' }] },
    })).resolves.toBeUndefined();
  });

  it('returns changed when a held decision revision no longer matches', async () => {
    const fx = source([], row());
    await expect(fx.waiting.answer('8', {
      rev: 'old-revision', answerId: 'answer-1', answer: { action: 'answer', answers: [{ index: 0, value: 'red' }] },
    })).rejects.toMatchObject({ code: 'changed' });
  });

  it('requires plan detail to be opened and separates rejection from revision', () => {
    const fx = source([row({ status: 'phase_review', planMarkdown: 'plan', pendingQuestions: null })]);
    const item = fx.waiting.list()[0];
    expect(item).toMatchObject({ titleKey: 'plan', openFirst: true, choices: [] });
    expect(() => fx.waiting.check('8', { action: 'revise', comment: 'fix it' })).not.toThrow();
    expect(() => fx.waiting.check('8', { action: 'reject' })).not.toThrow();
  });
});
