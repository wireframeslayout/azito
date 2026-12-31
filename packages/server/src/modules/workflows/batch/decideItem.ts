import { StepRequestOutdatedError } from '../steps/errors';
import type { StepRunner } from '../steps/StepRunner';
import type { BatchCoordinator } from './BatchCoordinator';
import type { WaitingBatchItem, WaitingBatchItems } from './waitingBatchItems';

/** What a person can answer about an item that waits. */
export type ItemDecision = 'retry' | 'skip' | 'skip_dependents' | 'skip_unlink' | 'stop';

/** The answers an item can be given: with others waiting for it, skipping says what becomes of them. */
export function itemDecisions({ dependents }: WaitingBatchItem): ItemDecision[] {
  return dependents.length === 0 ? ['retry', 'skip', 'stop'] : ['retry', 'skip_dependents', 'skip_unlink', 'stop'];
}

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
    const written = await state.write(rowId, () => {
      const now = waiting.find(itemId)!;
      if (now.item.decisionAnswerId === answerId) return true;
      if (!now.open || now.rev !== rev || !state.wanted(rowId) || !itemDecisions(now).includes(decision)) return false;
      state.items.setAnswer(itemId, answerId);
      // With the answer, so that a hub that goes away before the run is stopped does not go on with the batch.
      if (decision === 'stop') state.requestStop(rowId);
      else if (decision === 'retry') state.items.setState(itemId, 'waiting', null);
      else state.items.setState(itemId, 'skipped', now.item.reason);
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
