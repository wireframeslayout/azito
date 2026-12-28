import { randomUUID } from 'crypto';
import { StepReportError } from '../errors';
import type { StepReport } from './decideStepEnd';
import { WAITING_FOR_PLACE, type SqliteStepSessionRepository, type StepSessionRow } from './SqliteStepSessionRepository';

const TEXT_MAX = 4000;

export interface StepReportInput {
  outcome: StepReport['outcome'];
  summary: string;
  reason?: string;
  question?: string;
}

function assertShort(name: string, text: string | null): void {
  const length = text === null ? 0 : [...text].length;
  if (length <= TEXT_MAX) return;
  throw new StepReportError('text_too_long', `${name} is ${length} characters; ${TEXT_MAX} at most. Shorten it and call step_report again`);
}

function required(name: string, outcome: string, text: string | undefined): string {
  if (text?.trim()) return text;
  throw new StepReportError('missing_field', `outcome "${outcome}" needs ${name}`);
}

/** Takes what the agent of a step says of it. Which step is decided by the conversation that says it, never by an argument. */
export class StepReports {
  constructor(private rows: SqliteStepSessionRepository) {}

  hasRunningStep(sessionId: number): boolean {
    return this.rows.running(sessionId) !== null;
  }

  /** A second report of the same message takes the place of the first. */
  report(sessionId: number, input: StepReportInput): { received: true; next: string } {
    const row = this.runningRow(sessionId);
    const report: StepReport = {
      outcome: input.outcome,
      summary: input.summary,
      reason: input.outcome === 'failed' ? required('reason', 'failed', input.reason) : null,
      question: input.outcome === 'question' ? required('question', 'question', input.question) : null,
      questionId: randomUUID(),
    };
    assertShort('summary', report.summary);
    assertShort('reason', report.reason);
    assertShort('question', report.question);
    this.rows.setReport(row.run, row.id, report, row.commandId!);
    return { received: true, next: 'The report was received. You may end your reply now.' };
  }

  private runningRow(sessionId: number): StepSessionRow {
    const row = this.rows.running(sessionId);
    // A row that waits for a place has sent nothing yet: what arrives now is not about it.
    if (row && row.reason !== WAITING_FOR_PLACE) return row;
    throw new StepReportError('step_not_running', 'This conversation has no step running: nothing was recorded');
  }
}
