import type { StepEnd } from '../StepRuntime';
import type { StepTurn } from './StepConversations';

/** What the agent said of its step with `step_report`. */
export interface StepReport {
  outcome: 'done' | 'failed' | 'question';
  summary: string;
  reason: string | null;
  /** The answer of an evaluation that is done. */
  choice: string | null;
  question: string | null;
  questionId: string;
}

export interface StepEndInput {
  look: StepTurn;
  /** The report made for the message being waited on; null when there is none. */
  report: StepReport | null;
  askedAgain: boolean;
  /** Nothing has happened for long enough that no turn of the agent's own is about to start. */
  quiet: boolean;
  /** What is scheduled has been waited for long enough. */
  scheduleExpired: boolean;
}

export type StepEndDecision =
  | { type: 'wait' }
  /** Look again when the schedules have been waited for long enough. */
  | { type: 'wait_schedule' }
  /** Look again when it has been quiet for long enough. */
  | { type: 'wait_quiet' }
  /** The agent waits for the user to answer it in the conversation. */
  | { type: 'request'; requestId: number }
  | { type: 'ask_again' }
  | { type: 'end'; end: StepEnd };

function endOfReport(report: StepReport): StepEnd {
  if (report.outcome === 'question') return { outcome: 'question', questionId: report.questionId, question: report.question! };
  const { outcome, summary, reason, choice } = report;
  return outcome === 'done' ? { outcome, summary, reason, choice } : { outcome, summary, reason };
}

/** The turn that did not end well: the message's own, or a later one of the agent's. The state is the hub's word. */
function failureOf({ turn, lastResult }: StepTurn): { reason: string; agentText?: string } | null {
  const of = (state: string, why: string | null) => ({ reason: state, ...(why !== null && { agentText: why }) });
  if (turn!.state !== 'completed') return of(turn!.state, turn!.reason);
  if (!lastResult || lastResult.end === 'completed') return null;
  return of(lastResult.end, lastResult.reason);
}

/** What to do about a step's conversation, from where it stands and what was reported. No side effects. */
export function decideStepEnd({ look, report, askedAgain, quiet, scheduleExpired }: StepEndInput): StepEndDecision {
  if (look.requestId !== null) return { type: 'request', requestId: look.requestId };
  if (look.turn === null || look.turn.state === 'accepted' || look.turn.state === 'running' || look.working) return { type: 'wait' };
  const failure = failureOf(look);
  if (failure !== null) return { type: 'end', end: { outcome: 'error', ...failure } };
  if (report) return { type: 'end', end: endOfReport(report) };
  if (look.background) return { type: 'wait' };
  if (look.scheduled && !scheduleExpired) return { type: 'wait_schedule' };
  if (!quiet) return { type: 'wait_quiet' };
  if (!askedAgain) return { type: 'ask_again' };
  const reply = look.lastResult?.reply;
  return { type: 'end', end: { outcome: 'no_report', reason: null, ...(reply && { agentText: reply }) } };
}
