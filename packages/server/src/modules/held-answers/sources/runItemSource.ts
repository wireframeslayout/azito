import type { z } from 'zod';
import type { runItemAnswerSchema } from '@azito/contract';
import type { RetryPlace } from '../../workflows/batch/BatchCoordinator';
import { itemDecisions, type ItemDecision } from '../../workflows/batch/decideItem';
import type { RunItem } from '../../workflows/batch/SqliteRunItemRepository';
import type { WaitingBatchItem, WaitingBatchItems } from '../../workflows/batch/waitingBatchItems';
import { StepRequestOutdatedError } from '../../workflows/steps/errors';
import { itemNumber, SourceRefusal, type AnswerChoice, type AnswerSource, type SourceItem } from '../AnswerSource';

export type RunItemAnswer = z.infer<typeof runItemAnswerSchema>;

/** What the coordinator does with the items: there only where batches are carried out. */
export interface BatchAnswers {
  decide(itemId: number, input: { rev: string; decision: ItemDecision; answerId: string }): Promise<void>;
  retryPlace(item: RunItem): Promise<RetryPlace>;
}

export interface RunItemSourceDeps {
  waiting: WaitingBatchItems;
  batch: BatchAnswers | null;
}

const CHOICES: Record<ItemDecision, Pick<AnswerChoice, 'label' | 'labelKey'>> = {
  remerge: { label: 'もう一度取り込む', labelKey: 'remerge' },
  retry: { label: 'もう一度', labelKey: 'retry' },
  skip: { label: 'とばして先へ', labelKey: 'skip' },
  skip_dependents: { label: '頼っているものも一緒にとばす', labelKey: 'skip_dependents' },
  skip_unlink: { label: '頼りを外して始める', labelKey: 'skip_unlink' },
  stop: { label: 'まとめ全体を止める', labelKey: 'stop_batch' },
};

const itemOf = (entry: WaitingBatchItem): SourceItem => ({
  source: 'run_item',
  itemId: String(entry.item.id),
  threadId: entry.item.threadId,
  projectId: entry.projectId,
  title: entry.threadTitle,
  open: entry.open,
  rev: entry.rev,
  irreversible: false,
  createdAt: entry.createdAt,
  kind: 'confirm',
  // What a choice takes with it (the sub-threads that wait, the files not committed) is read in the detail.
  openFirst: true,
  choices: itemDecisions(entry).map((decision) => ({ id: decision, ...CHOICES[decision], recommended: false, answer: { action: decision } })),
  commentable: null,
  sessionId: null,
});

/** The sub-threads of batches that wait for a person. */
export function runItemSource({ waiting, batch }: RunItemSourceDeps): AnswerSource<RunItemAnswer> {
  const find = (itemId: string): WaitingBatchItem | null => {
    const id = itemNumber(itemId);
    return id === null ? null : waiting.find(id);
  };
  const require = (itemId: string): WaitingBatchItem => {
    const entry = find(itemId);
    if (!entry) throw new SourceRefusal('not_found', 'No such item');
    return entry;
  };
  const carried = (): BatchAnswers => {
    if (!batch) throw new SourceRefusal('batch_not_available', 'This version cannot carry out a batch of sub-threads yet');
    return batch;
  };

  return {
    list: () => waiting.list().map(itemOf),
    read: (itemId) => {
      const entry = find(itemId);
      return entry && itemOf(entry);
    },
    detail: async (itemId) => {
      const entry = find(itemId);
      return entry && {
        reason: entry.item.reason ?? '',
        parentThreadId: entry.parentThreadId,
        threadId: entry.item.threadId,
        attempt: entry.attempt?.number ?? 0,
        dependents: entry.dependents,
        merge: waiting.merge(entry),
        retry: await carried().retryPlace(entry.item),
      };
    },
    check: (itemId, answer) => {
      const entry = require(itemId);
      carried();
      if (!entry.open) throw new SourceRefusal('already_answered', 'It does not wait for an answer any more');
      if (!itemDecisions(entry).includes(answer.action)) {
        throw new SourceRefusal('answer_mismatch', 'This answer is not one the sub-thread can be given now');
      }
    },
    answer: async (itemId, { rev, answer, answerId }) => {
      const { item } = require(itemId);
      try {
        await carried().decide(item.id, { rev, decision: answer.action, answerId });
      } catch (err) {
        if (!(err instanceof StepRequestOutdatedError)) throw err;
        throw new SourceRefusal(err.code, err.message);
      }
    },
  };
}
