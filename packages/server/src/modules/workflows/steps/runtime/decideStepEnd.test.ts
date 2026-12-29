import { describe, expect, it } from 'vitest';
import { decideStepEnd, type StepEndInput, type StepReport } from './decideStepEnd';
import type { StepTurn } from './StepConversations';

const idle: StepTurn = {
  number: 7, turn: { state: 'completed', reason: null }, working: false, background: false, scheduled: false,
  lastResult: { end: 'completed', reason: null, reply: 'all good' }, requestId: null,
};
const report = (more: Partial<StepReport> = {}): StepReport => (
  { outcome: 'done', summary: 's', reason: null, choice: null, question: null, questionId: 'q1', ...more }
);
const decide = (look: Partial<StepTurn> = {}, more: Partial<StepEndInput> = {}) => decideStepEnd({
  look: { ...idle, ...look }, report: null, askedAgain: false, quiet: true, scheduleExpired: false, ...more,
});
const done = { type: 'end', end: { outcome: 'done', summary: 's', reason: null, choice: null } };

describe('decideStepEnd', () => {
  it('waits for the turn a report was made in', () => {
    expect(decide({ turn: { state: 'running', reason: null } }, { report: report() })).toEqual({ type: 'wait' });
    expect(decide({ turn: null }, { report: report() })).toEqual({ type: 'wait' });
    expect(decide({ working: true }, { report: report() })).toEqual({ type: 'wait' });
    expect(decide({}, { report: report() })).toEqual(done);
  });

  it('ends on a report although background work or a schedule is left', () => {
    expect(decide({ background: true }, { report: report() })).toEqual(done);
    expect(decide({ scheduled: true }, { report: report() })).toEqual(done);
  });

  it('waits for background work when there is no report', () => {
    expect(decide({ background: true })).toEqual({ type: 'wait' });
    expect(decide({ background: true }, { askedAgain: true })).toEqual({ type: 'wait' });
  });

  it('waits for a schedule, but not for ever', () => {
    expect(decide({ scheduled: true })).toEqual({ type: 'wait_schedule' });
    expect(decide({ scheduled: true }, { scheduleExpired: true })).toEqual({ type: 'ask_again' });
  });

  it('does not use a report of a turn that did not end well', () => {
    for (const state of ['interrupted', 'broken', 'failed'] as const) {
      expect(decide({ turn: { state, reason: 'why' } }, { report: report() }))
        .toEqual({ type: 'end', end: { outcome: 'error', reason: `${state}: why` } });
    }
    // A later turn of the agent's own.
    expect(decide({ lastResult: { end: 'failed', reason: 'boom', reply: '' } }, { report: report() }))
      .toEqual({ type: 'end', end: { outcome: 'error', reason: 'failed: boom' } });
  });

  it('asks once more after a quiet while, then gives up with the last reply', () => {
    expect(decide({}, { quiet: false })).toEqual({ type: 'wait_quiet' });
    expect(decide()).toEqual({ type: 'ask_again' });
    expect(decide({}, { askedAgain: true })).toEqual({ type: 'end', end: { outcome: 'no_report', reason: 'all good' } });
    expect(decide({ lastResult: null }, { askedAgain: true }))
      .toEqual({ type: 'end', end: { outcome: 'no_report', reason: 'the agent ended its turn without a report' } });
  });

  it('passes a failure and a question on', () => {
    expect(decide({}, { report: report({ outcome: 'failed', reason: 'no' }) }))
      .toEqual({ type: 'end', end: { outcome: 'failed', summary: 's', reason: 'no' } });
    expect(decide({}, { report: report({ outcome: 'question', question: 'Which?' }) }))
      .toEqual({ type: 'end', end: { outcome: 'question', questionId: 'q1', question: 'Which?' } });
  });

  it('tells of a permission request while the turn is still open', () => {
    expect(decide({ requestId: 3, turn: { state: 'running', reason: null }, working: true })).toEqual({ type: 'request', requestId: 3 });
  });
});
