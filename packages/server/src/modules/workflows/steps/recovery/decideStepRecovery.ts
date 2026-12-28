import type { StepRow } from '../StepRow';
import { REQUEST_QUESTION_PREFIX, type RestoredStep, type StepRecoveryFacts } from '../StepRuntime';

/** A reason written on a `running` row before it is called off: the row is being given up. */
const GIVING_UP = /^(start|answer|resume|recovery)_failed: /;

export interface StepRecoveryInput {
  row: StepRow;
  facts: StepRecoveryFacts;
  /** The question of this row the run was told of, or null. */
  questionId: string | null;
  snapshotTrusted: boolean;
}

export type StepRecoveryDecision =
  | { type: 'none' }
  /** The row is called off, and its conversation may still be at its work. */
  | { type: 'stop' }
  | { type: 'give_up'; reason: string }
  /** Nothing was handed to a conversation: the row is asked again from the start. */
  | { type: 'restart' }
  /** The row goes on in its conversation; `send` says its message still has to reach it. */
  | { type: 'resume'; send: boolean; restored: RestoredStep };

function restoredState(row: StepRow, facts: StepRecoveryFacts, questionId: string | null): Pick<RestoredStep, 'told' | 'requestId'> {
  const request = questionId?.startsWith(REQUEST_QUESTION_PREFIX) ? Number(questionId.slice(REQUEST_QUESTION_PREFIX.length)) : null;
  // A question written down as told that the run does not hold is told again.
  const told = facts.reportQuestionId !== null && facts.reportQuestionId === facts.toldQuestionId
    && facts.reportQuestionId === questionId && facts.reportQuestionId !== row.answeredQuestionId;
  return { told: told ? facts.commandId : null, requestId: request };
}

/** What to do about one row after a restart of the hub, from what is written down and where its conversation stands. */
export function decideStepRecovery({ row, facts, questionId, snapshotTrusted }: StepRecoveryInput): StepRecoveryDecision {
  if (row.state === 'cancelled') return facts.busy ? { type: 'stop' } : { type: 'none' };
  if (row.state !== 'running') return { type: 'none' };
  if (row.reason !== null && GIVING_UP.test(row.reason)) return { type: 'give_up', reason: row.reason };
  if (facts.sessionId === null) {
    if (facts.commandId !== null) return { type: 'give_up', reason: 'conversation_gone' };
    return snapshotTrusted ? { type: 'restart' } : { type: 'give_up', reason: 'snapshot_mismatch' };
  }
  if (facts.absence !== null) return { type: 'give_up', reason: `conversation_${facts.absence}` };
  // The report still names the answered question: no message with the answer has been made yet.
  const unanswered = facts.answer !== null && facts.reportQuestionId === row.answeredQuestionId;
  if (!unanswered && !facts.recorded && !facts.hasText) return { type: 'give_up', reason: 'message_lost' };
  return {
    type: 'resume',
    send: !unanswered && !facts.recorded,
    restored: {
      ...restoredState(row, facts, questionId),
      answer: unanswered ? { questionId: row.answeredQuestionId!, text: facts.answer! } : null,
    },
  };
}
