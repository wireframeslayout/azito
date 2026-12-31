/** What an item's merge is asked about. */
export interface MergeSubject {
  itemId: number;
  threadId: number;
  parentRunId: number;
  childRunId: number;
}

export type MergeResult =
  | { type: 'merged'; commit: string }
  | { type: 'conflict' }
  /** Something is not as it has to be: a person looks, and nothing was touched. */
  | { type: 'check'; reason: string };

/** Takes the work of a sub-thread's run into the parent's work branch. */
export interface MergePort {
  merge(subject: MergeSubject): Promise<MergeResult>;
  /** What became of a merge the hub stopped in the middle of; `not_merged` has left nothing and may be asked again. */
  inspect(subject: MergeSubject): Promise<MergeResult | { type: 'not_merged' }>;
}
