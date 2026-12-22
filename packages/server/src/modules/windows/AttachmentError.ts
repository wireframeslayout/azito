export type AttachmentFailure = 'window_not_found' | 'empty' | 'too_large' | 'agent_outdated' | 'unsafe_folder';

/** A refusal with a reason the caller can act on. `detail` (only `unsafe_folder`) says in words which folder was refused and why. */
export class AttachmentError extends Error {
  constructor(readonly reason: AttachmentFailure, readonly detail?: string) {
    super(detail === undefined ? reason : `${reason}: ${detail}`);
    this.name = 'AttachmentError';
  }
}
