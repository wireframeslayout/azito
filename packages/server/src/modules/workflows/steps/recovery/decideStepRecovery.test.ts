import { describe, expect, it } from 'vitest';
import type { StepRow } from '../StepRow';
import type { StepRecoveryFacts } from '../StepRuntime';
import { decideStepRecovery, type StepRecoveryInput } from './decideStepRecovery';

const row = (more: Partial<StepRow> = {}): StepRow => ({
  id: 1, runId: 1, stepId: 'a', attempt: 1, lane: 0, state: 'running', profile: 'p', reason: null, summary: null, choice: null, comment: null,
  causedBy: null, endedAt: null, answeredQuestionId: null, decisionAnswerId: null, pushCheck: null, pushTold: false, pushBase: null, files: null, ...more,
});

const facts = (more: Partial<StepRecoveryFacts> = {}): StepRecoveryFacts => ({
  sessionId: 7, commandId: 'c1', hasText: false, recorded: true, toldQuestionId: null, reportQuestionId: null,
  answer: null, absence: null, busy: false, ...more,
});

const decide = (more: Partial<StepRecoveryInput> = {}) => decideStepRecovery({
  row: row(), facts: facts(), questionId: null, snapshotTrusted: true, ...more,
});

const resume = (more: object = {}) => ({ type: 'resume', send: false, restored: { told: null, requestId: null, answer: null }, ...more });
const unassigned = facts({ sessionId: null, commandId: null, recorded: false });

describe('decideStepRecovery', () => {
  it('asks a row again that no conversation was given', () => {
    expect(decide({ facts: unassigned })).toEqual({ type: 'restart' });
  });

  it('sends the message again that its conversation never wrote down', () => {
    expect(decide({ facts: facts({ recorded: false, hasText: true }) })).toEqual(resume({ send: true }));
    expect(decide({ facts: facts({ recorded: false }) })).toEqual({ type: 'give_up', reason: 'message_lost' });
  });

  it('only watches a message its conversation has, with or without a report', () => {
    expect(decide()).toEqual(resume());
    expect(decide({ facts: facts({ reportQuestionId: 'q1' }) })).toEqual(resume());
  });

  it('keeps a question the run was told of, and tells one again that the run does not hold', () => {
    const told = facts({ reportQuestionId: 'q1', toldQuestionId: 'q1' });
    expect(decide({ facts: told, questionId: 'q1' })).toEqual(resume({ restored: { told: 'c1', requestId: null, answer: null } }));
    expect(decide({ facts: told })).toEqual(resume());
  });

  it('hands over an answer no message was made of', () => {
    const pending = facts({ reportQuestionId: 'q1', toldQuestionId: 'q1', answer: 'blue' });
    expect(decide({ row: row({ answeredQuestionId: 'q1' }), facts: pending }))
      .toEqual(resume({ restored: { told: null, requestId: null, answer: { questionId: 'q1', text: 'blue' } } }));
  });

  it('sends the message of an answer that was made and not written down', () => {
    const made = facts({ answer: 'blue', recorded: false, hasText: true });
    expect(decide({ row: row({ answeredQuestionId: 'q1' }), facts: made })).toEqual(resume({ send: true }));
  });

  it('keeps the permission request the run was told of', () => {
    expect(decide({ questionId: 'request:12' })).toEqual(resume({ restored: { told: null, requestId: 12, answer: null } }));
  });

  it.each(['start_failed: x', 'answer_failed: x', 'resume_failed: x', 'recovery_failed: x'])('goes on giving a row up: %s', (reason) => {
    expect(decide({ row: row({ reason }) })).toEqual({ type: 'give_up', reason });
  });

  it('stops the conversation of a cancelled row only while it is at that work', () => {
    const cancelled = row({ state: 'cancelled' });
    expect(decide({ row: cancelled, facts: facts({ busy: true }) })).toEqual({ type: 'stop' });
    expect(decide({ row: cancelled })).toEqual({ type: 'none' });
  });

  it.each(['gone', 'archived', 'in_terminal'] as const)('leaves a row to a person whose conversation is %s', (absence) => {
    expect(decide({ facts: facts({ absence }) })).toEqual({ type: 'give_up', reason: `conversation_${absence}` });
  });

  it('leaves a row to a person whose conversation row is gone', () => {
    expect(decide({ facts: facts({ sessionId: null }) })).toEqual({ type: 'give_up', reason: 'conversation_gone' });
  });

  it('makes no new request from a snapshot that cannot be trusted, and still watches what was asked', () => {
    expect(decide({ facts: unassigned, snapshotTrusted: false })).toEqual({ type: 'give_up', reason: 'snapshot_mismatch' });
    expect(decide({ snapshotTrusted: false })).toEqual(resume());
  });

  it.each(['done', 'failed', 'confirm'] as const)('does nothing about a row that is %s', (state) => {
    expect(decide({ row: row({ state }) })).toEqual({ type: 'none' });
  });
});
