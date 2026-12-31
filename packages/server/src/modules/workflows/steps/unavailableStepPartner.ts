// The partner of a kind of step this build cannot carry out yet. No run with such a step is started (`unavailableReason`),
// so it is asked nothing to begin with; a row that is there all the same starts no conversation and can be called off.
import type { StepPartner } from './KindStepRuntime';
import { BATCH_NOT_AVAILABLE } from './stepKinds';

const refuse = (): Promise<never> => Promise.reject(new Error(BATCH_NOT_AVAILABLE));

export const unavailableStepPartner: StepPartner = {
  start: refuse,
  answer: refuse,
  resume: refuse,
  cancel: () => Promise.resolve(),
  release: () => Promise.resolve(),
  decideRecovery: ({ row }) => (row.state === 'running' ? { type: 'give_up', reason: BATCH_NOT_AVAILABLE } : { type: 'none' }),
  isBusy: () => false,
};
