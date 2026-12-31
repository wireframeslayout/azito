import type { ProjectClosingDeps } from '../projectClosing';

/** For a test of the project's closing that has no conversation to end and no folder to clear. */
export const NOTHING_TO_CLEAR: Pick<ProjectClosingDeps, 'conversations' | 'worktrees' | 'unitPlaces'> = {
  conversations: { endForDeletion: async () => ({ left: [], notStopped: [] }), heldByTerminals: () => [], refusingByTerminals: async () => [] },
  worktrees: { removeStepsWorktreeOf: async () => null },
  unitPlaces: async () => [],
};
