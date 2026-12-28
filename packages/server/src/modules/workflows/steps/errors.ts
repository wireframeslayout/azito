/** A person's answer to something that no longer waits for it. Nothing was changed. */
export class StepRequestOutdatedError extends Error {
  constructor(readonly code: 'confirm_outdated' | 'answer_outdated' | 'snapshot_mismatch', message: string) {
    super(message);
    this.name = 'StepRequestOutdatedError';
  }
}
