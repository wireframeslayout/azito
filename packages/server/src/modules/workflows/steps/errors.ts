/** A person's decision or answer that is not taken. Nothing was changed. */
export class StepRequestOutdatedError extends Error {
  constructor(
    readonly code: 'confirm_outdated' | 'answer_outdated' | 'answer_in_conversation' | 'snapshot_mismatch' | 'choice_required' | 'invalid_choice' | 'partner_still_running'
      // Of a batch's items (`batch/decideItem.ts`), and of sending a batch back once it has merged.
      | 'not_found' | 'changed' | 'batch_cannot_redo' | 'merge_in_progress'
      | 'nothing_to_recheck',
    message: string,
  ) {
    super(message);
    this.name = 'StepRequestOutdatedError';
  }
}

/** A `step_report` that is not taken. Nothing was recorded; the message is for the agent to read. */
export class StepReportError extends Error {
  constructor(
    readonly code: 'step_not_running' | 'awaiting_answer' | 'missing_field' | 'text_too_long'
      | 'choice_required' | 'invalid_choice' | 'choice_not_allowed',
    message: string,
  ) {
    super(message);
    this.name = 'StepReportError';
  }
}
