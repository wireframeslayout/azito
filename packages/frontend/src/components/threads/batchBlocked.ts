import type { ThreadDetail } from './threadTypes';

export type BatchState = NonNullable<ThreadDetail['batch']>['state'];

/** How what a held sub-thread cannot do is said: a batch that is done with it only has to end. */
export const blockedKey = (state: BatchState): string => (
  state === 'done' || state === 'skipped' ? 'thread.batch.blockedAfter' : 'thread.batch.blocked'
);
