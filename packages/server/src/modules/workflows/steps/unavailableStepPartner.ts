// The partner of a `threads` step where nothing carries one out: there is no way to merge yet. No such run is started,
// so it is asked nothing to begin with; a row that is there all the same starts no conversation and can be called off.
import type { BatchStepPartner } from './KindStepRuntime';
import { BATCH_NOT_AVAILABLE } from './stepKinds';

const refuse = (): Promise<never> => Promise.reject(new Error(BATCH_NOT_AVAILABLE));

export const unavailableStepPartner: BatchStepPartner = {
  // Nothing is held: there is nobody to let go of it.
  record: () => undefined,
  start: refuse,
  answer: refuse,
  resume: refuse,
  cancel: () => Promise.resolve(),
  release: () => Promise.resolve(),
  releaseAfterStep: () => Promise.resolve(),
  decideRecovery: ({ row }) => (row.state === 'running' ? { type: 'give_up', reason: BATCH_NOT_AVAILABLE } : { type: 'none' }),
  isBusy: () => false,
};
