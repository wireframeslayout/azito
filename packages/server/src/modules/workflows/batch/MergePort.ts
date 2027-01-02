import type { BatchItemReason, BatchMergeCheck } from '@azito/shared';

/** What an item's merge is asked about. */
export interface MergeSubject {
  itemId: number;
  threadId: number;
  parentRunId: number;
  childRunId: number;
}

export type MergeResult =
  /** `no_changes`: the parent had it all already. `by_hand`: a person had taken it in. */
  | { type: 'merged'; commit: string; note?: 'no_changes' | 'by_hand' }
  /** The merge was taken back; `files` are the ones that conflicted. */
  | { type: 'conflict'; files: string[] }
  /** Something is not as it has to be: a person looks. `head` is where the parent is, when it is not where it was left. */
  | { type: 'check'; reason: BatchMergeCheck; head?: string }
  /**
   * A git of a merge still runs in the parent's folder, or it cannot be told: nothing is decided, the item is held and
   * asked about again.
   */
  | { type: 'unsettled'; reason: BatchItemReason };

/** Takes the work of a sub-thread's run into the parent's work branch. */
export interface MergePort {
  merge(subject: MergeSubject): Promise<MergeResult>;
  /** What became of a merge the hub stopped in the middle of; `not_merged` has left nothing and may be asked again. */
  inspect(subject: MergeSubject): Promise<MergeResult | { type: 'not_merged' }>;
  /**
   * The untracked files of the folder of a sub-thread's run that taking `commit` in would write over; none when it cannot
   * be read.
   */
  blockingUntracked(childRunId: number, commit: string): Promise<string[]>;
  /** Whether git is in the middle of something in the parent's folder. */
  parentInOperation(parentRunId: number): Promise<boolean>;
}
