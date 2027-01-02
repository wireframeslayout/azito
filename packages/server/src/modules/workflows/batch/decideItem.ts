import { StepRequestOutdatedError } from '../steps/errors';
import type { StepRunner } from '../steps/StepRunner';
import type { BatchCoordinator } from './BatchCoordinator';
import type { WaitingBatchItem, WaitingBatchItems } from './waitingBatchItems';

/** What a person can answer about an item that waits. */
export type ItemDecision = 'remerge' | 'retry' | 'skip' | 'skip_dependents' | 'skip_unlink' | 'stop';

/** The answers an item can be given: with others waiting for it, skipping says what becomes of them. */
export function itemDecisions({ item, dependents, attempt }: WaitingBatchItem): ItemDecision[] {
  const decisions: ItemDecision[] = dependents.length === 0 ? ['retry', 'skip', 'stop'] : ['retry', 'skip_dependents', 'skip_unlink', 'stop'];
  // What stopped at the merge can be merged again, without another run.
  return item.reason?.startsWith('merge_') && attempt?.childRunId ? ['remerge', ...decisions] : decisions;
}

/** The reasons a file in its way gives a fix: once it is moved, "again" is the fix, not the sub-thread's whole work. */
const BLOCKED_FIX = /^(merge_check|child_failed): fix_blocked_by_untracked: /;

export interface DecideItemDeps {
  waiting: WaitingBatchItems;
  coordinator: BatchCoordinator;
  runner: Pick<StepRunner, 'stop'>;
}

const outdated = (): StepRequestOutdatedError => new StepRequestOutdatedError('changed', 'It has changed since it was read');

/** Writes what a person answered about an item, as long as it is as it was shown. The same `answerId` is taken once. */
export async function decideItem(
  { waiting, coordinator, runner }: DecideItemDeps,
  itemId: number, { rev, decision, answerId }: { rev: string; decision: ItemDecision; answerId: string },
): Promise<void> {
  const { state } = coordinator;
  const shown = waiting.find(itemId);
  if (!shown) throw new StepRequestOutdatedError('not_found', 'No such item');
  const rowId = shown.item.runStepId;
  const taken = shown.item.decisionAnswerId === answerId;
  if (!taken) {
    if (decision.startsWith('skip')) await coordinator.assertSkippable(rowId);
    const written = await state.write(rowId, () => {
      const now = waiting.find(itemId)!;
      if (now.item.decisionAnswerId === answerId) return true;
      if (!now.open || now.rev !== rev || !state.wanted(rowId) || !itemDecisions(now).includes(decision)) return false;
      state.items.setAnswer(itemId, answerId);
      // With the answer, so that a hub that goes away before the run is stopped does not go on with the batch.
      if (decision === 'stop') state.requestStop(rowId);
      else if (decision === 'remerge') {
        // Where the parent's branch was shown to be is now where the batch takes it to be.
        if (now.item.seenHead !== null) state.setKnownHead(rowId, now.item.seenHead);
        state.items.setSeenHead(itemId, null);
        state.items.setRemergeAsked(now.attempt!.id);
        state.items.setState(itemId, 'merging', null);
      } else if (decision === 'retry') {
        const present = new Set(state.items.list(rowId).map((each) => each.threadId));
        // A sub-thread that was deleted is not waited for again.
        state.items.setAfter(itemId, now.item.after.filter((threadId) => present.has(threadId)));
        state.items.setState(itemId, 'waiting', null);
        if (BLOCKED_FIX.test(now.item.reason ?? '')) state.items.setFixAgain(now.attempt!.id);
      } else state.items.setState(itemId, 'skipped', now.item.reason);
      if (decision === 'skip_dependents') {
        const along = new Set(now.dependents.map((each) => each.threadId));
        for (const item of state.items.list(rowId).filter((each) => along.has(each.threadId))) {
          state.items.setState(item.id, 'skipped', `skipped_with: #${now.item.threadId}`);
        }
      }
      return true;
    });
    if (written === undefined) throw new Error('The hub is stopping: the answer was not written');
    if (!written) throw outdated();
  }
  // Also for an answer taken before: a stop the hub did not see through is asked again.
  if (decision === 'stop') await runner.stop(state.parent(rowId)!.run);
  else coordinator.decided(rowId, itemId);
}
