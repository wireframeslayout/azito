import { describe, expect, it } from 'vitest';
import { runProgressView } from './runProgressView';
import type { WaitingStepRow } from './SqliteRunStepRepository';
import type { StepState } from './StepRow';
import { evaluate, step } from './testing/snapshotSteps';

let rowId = 0;
function row(stepId: string, state: StepState, more: Partial<WaitingStepRow> = {}): WaitingStepRow {
  rowId += 1;
  return {
    id: rowId, runId: 1, stepId, attempt: 1, lane: 0, state, profile: 'std', reason: null, summary: null, choice: null, comment: null,
    causedBy: null, endedAt: null, answeredQuestionId: null, decisionAnswerId: null, pushCheck: null, pushTold: false, pushBase: null, files: null, startedAt: '2026-01-01', sessionId: null, sessionNumber: null, reasonParts: null,
    ...more,
  };
}

const statuses = (view: ReturnType<typeof runProgressView>) => view.map((s) => [s.id, s.status, s.attempt]);

describe('runProgressView', () => {
  it('holds the confirmation of partners beside each other back until the last of them ends', () => {
    const steps = [step('review', [], { profiles: ['a', 'b'], confirm: true }), step('push', ['review'])];
    const first = row('review', 'confirm', { profile: 'a' });
    const second = row('review', 'running', { lane: 1, profile: 'b' });
    const [atWork] = runProgressView(steps, [first, second], [], true);
    expect([atWork.status, atWork.waitingItem]).toEqual(['running', null]);
    expect(atWork.partners.map((p) => p.name)).toEqual(['review 1/2 [a]', 'review 2/2 [b]']);
    const [waiting, after] = runProgressView(steps, [first, { ...second, state: 'confirm' }], [], true);
    expect([waiting.status, waiting.waitingItem]).toEqual(['confirm', { source: 'run_step', id: String(first.id) }]);
    expect(after.status).toBe('pending');
  });

  it('points a question and a permission request at their own items', () => {
    const rows = [row('plan', 'running')];
    const steps = [step('plan')];
    const question = { stepRowId: rows[0].id, text: 'Which?', type: 'text' as const };
    expect(runProgressView(steps, rows, [{ ...question, questionId: 'q1' }], true)[0])
      .toMatchObject({ status: 'confirm', waitingItem: { source: 'run_step', id: String(rows[0].id) } });
    expect(runProgressView(steps, rows, [{ ...question, questionId: 'request:41' }], true)[0])
      .toMatchObject({ status: 'confirm', waitingItem: { source: 'session_request', id: '41' } });
  });

  it('says which steps the answer of an evaluation skips', () => {
    const steps = [
      evaluate('size', ['small', 'large']),
      step('design', ['size'], { when: { size: 'large' } }),
      step('build', ['size', 'design']),
    ];
    const view = runProgressView(steps, [row('size', 'done', { choice: 'small' })], [], true);
    expect(statuses(view)).toEqual([['size', 'done', 1], ['design', 'skipped', 0], ['build', 'pending', 0]]);
    expect(view[1].when).toEqual({ size: 'large' });
    expect(view[0].partners[0].choice).toBe('small');
  });

  it('counts the attempt of a step a failure sent back to', () => {
    const steps = [step('build'), step('review', ['build'], { onFail: 'build', maxRetries: 1 })];
    const view = runProgressView(steps, [
      row('build', 'done'), row('review', 'failed', { reason: 'findings' }), row('build', 'running', { attempt: 2 }),
    ], [], true);
    expect(statuses(view).map(([id, , attempt]) => [id, attempt])).toEqual([['build', 2], ['review', 1]]);
    expect(view[0].status).toBe('running');
  });

  it('shows what a stop called off as stopped, and awaits nobody', () => {
    const steps = [step('plan'), step('build', ['plan'])];
    const view = runProgressView(steps, [row('plan', 'cancelled', { reason: 'stopped_by_user' })], [], false);
    expect(view.map((s) => [s.status, s.waitingItem])).toEqual([['stopped', null], ['not_run', null]]);
  });
});
