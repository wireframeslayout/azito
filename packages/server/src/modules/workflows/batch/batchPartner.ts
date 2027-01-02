import type { BatchStepPartner } from '../steps/KindStepRuntime';
import type { BatchCoordinator } from './BatchCoordinator';

/** The partner of a `threads` step: the coordinator. It asks no conversation, so there is no question to answer. */
export function batchPartner(coordinator: BatchCoordinator): BatchStepPartner {
  return {
    record: (start) => coordinator.record(start),
    start: (start) => coordinator.start(start),
    answer: () => Promise.reject(new Error('A batch asks no question of its own')),
    cancel: (rowId) => coordinator.cancel(rowId),
    release: () => Promise.resolve(),
    releaseAfterStep: () => Promise.resolve(),
    // A batch has no conversation of its own.
    letGoAtRest: () => Promise.resolve(true),
    decideRecovery: ({ row }) => {
      if (row.state === 'running') return { type: 'resume', send: false, restored: { told: null, requestId: null, answer: null } };
      return coordinator.state.items.list(row.id).some((item) => item.endedAt === null) ? { type: 'stop' } : { type: 'none' };
    },
    resume: async (rowId) => coordinator.resume(rowId),
    isBusy: (rowId) => coordinator.isBusy(rowId),
  };
}
