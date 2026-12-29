/** Who added a reference by hand. Automatic ones are made by the system. */
export type ReferenceAuthor = { kind: 'operator' } | { kind: 'session'; sessionId: number };

export type ThreadReferenceErrorCode =
  | 'reference_not_found'
  | 'automatic_reference'
  | 'reference_limit'
  | 'invalid_target'
  | 'target_not_found'
  | 'self_reference';

export class ThreadReferenceError extends Error {
  readonly code: ThreadReferenceErrorCode;

  constructor(code: ThreadReferenceErrorCode, message: string) {
    super(message);
    this.name = 'ThreadReferenceError';
    this.code = code;
  }
}
