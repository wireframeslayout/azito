/** A person's answer to something that no longer waits for it. Nothing was changed. */
export class StepRequestOutdatedError extends Error {
  constructor(readonly code: 'confirm_outdated' | 'answer_outdated' | 'answer_in_conversation' | 'snapshot_mismatch', message: string) {
    super(message);
    this.name = 'StepRequestOutdatedError';
  }
}

/** A `step_report` that is not taken. Nothing was recorded; the message is for the agent to read. */
export class StepReportError extends Error {
  constructor(readonly code: 'step_not_running' | 'awaiting_answer' | 'missing_field' | 'text_too_long', message: string) {
    super(message);
    this.name = 'StepReportError';
  }
}
