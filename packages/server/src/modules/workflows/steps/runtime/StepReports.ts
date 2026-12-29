import { STEP_TEXT_MAX } from '@azito/contract';
import { randomUUID } from 'crypto';
import { StepReportError } from '../errors';
import type { SqliteStepsRunStore } from '../SqliteStepsRunStore';
import type { StepReport } from './decideStepEnd';
import type { SqliteStepSessionRepository, StepSessionRow } from './SqliteStepSessionRepository';

export interface StepReportInput {
  /** The code written in the step's message. */
  code: string;
  outcome: StepReport['outcome'];
  summary: string;
  reason?: string;
  question?: string;
  choice?: string;
}

function assertShort(name: string, text: string | null): void {
  const length = text === null ? 0 : [...text].length;
  if (length <= STEP_TEXT_MAX) return;
  throw new StepReportError('text_too_long', `${name} is ${length} characters; ${STEP_TEXT_MAX} at most. Shorten it and call step_report again`);
}

function required(name: string, outcome: string, text: string | undefined): string {
  if (text?.trim()) return text;
  throw new StepReportError('missing_field', `outcome "${outcome}" needs ${name}`);
}

/** Takes what the agent of a step says of it. Which step is decided by the conversation that says it, never by an argument. */
export class StepReports {
  constructor(private rows: SqliteStepSessionRepository, private runs: Pick<SqliteStepsRunStore, 'snapshot'>) {}

  hasRunningStep(sessionId: number): boolean {
    return this.rows.running(sessionId) !== null;
  }

  /** Whether the message the step waits on is not yet known to have been begun: a report of it would be refused. */
  awaitsBegin(sessionId: number): boolean {
    const row = this.rows.running(sessionId);
    return row !== null && (row.turnState === null || row.turnState === 'accepted');
  }

  /** A second report of the same message takes the place of the first, until a question of it waits for its answer. */
  report(sessionId: number, input: StepReportInput): { received: true; next: string } {
    const row = this.runningRow(sessionId, input.code);
    const report: StepReport = {
      outcome: input.outcome,
      summary: input.summary,
      reason: input.outcome === 'failed' ? required('reason', 'failed', input.reason) : null,
      choice: this.choiceOf(row, input),
      question: input.outcome === 'question' ? required('question', 'question', input.question) : null,
      questionId: randomUUID(),
    };
    assertShort('summary', report.summary);
    assertShort('reason', report.reason);
    assertShort('question', report.question);
    this.rows.setReport(row.run, row.id, report, row.commandId!);
    return { received: true, next: 'The report was received. You may end your reply now.' };
  }

  /** The answer to keep. A run whose snapshot cannot be trusted keeps none: it goes to a person whatever is reported. */
  private choiceOf(row: StepSessionRow, { outcome, choice }: StepReportInput): string | null {
    const snapshot = this.runs.snapshot(row.run);
    if (!snapshot) return null;
    const step = snapshot.steps.find((s) => s.id === row.stepId)!;
    if (step.kind !== 'evaluate' || outcome !== 'done') {
      if (choice === undefined) return null;
      throw new StepReportError('choice_not_allowed', 'Only the "done" report of an evaluation takes a choice: nothing was recorded. Call step_report again without it');
    }
    const retry = `nothing was recorded. Call step_report again with choice set to one of ${step.choices.map((answer) => `"${answer}"`).join(', ')}`;
    if (choice === undefined) throw new StepReportError('choice_required', `This step is an evaluation: ${retry}`);
    if (!step.choices.includes(choice)) throw new StepReportError('invalid_choice', `"${choice}" is not an answer of this step: ${retry}`);
    return choice;
  }

  private runningRow(sessionId: number, code: string): StepSessionRow {
    const row = this.rows.running(sessionId);
    // A conversation goes on from step to step: what is left of an earlier one must not speak for this one. Nor can a
    // report be about a message claude has not begun on.
    if (!row || row.reportCode !== code || row.turnState === null || row.turnState === 'accepted') {
      throw new StepReportError('step_not_running', 'No step waits for this report: nothing was recorded. Use the code of the latest step message you were given');
    }
    // Until the run is told, the question may still be put another way, in the same turn or one of the agent's own.
    if (row.report !== null && row.report.questionId === row.toldQuestionId) {
      throw new StepReportError('awaiting_answer', 'The step waits for the user to answer your question: nothing was recorded. End your reply; the answer arrives as a message');
    }
    return row;
  }
}
