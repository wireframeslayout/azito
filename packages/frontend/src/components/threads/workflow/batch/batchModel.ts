import type { WorkflowRunProgress } from '@azito/contract';

export type BatchItem = NonNullable<WorkflowRunProgress['steps'][number]['items']>[number];
export type BatchGroup = 'confirm' | 'running' | 'waiting' | 'done';
/** What is said of one item: its state, told apart from an item left unfinished by a run that is over. */
export type ItemStatus = BatchItem['state'] | 'unfinished';

const SETTLED: ReadonlySet<BatchItem['state']> = new Set(['done', 'carried', 'skipped', 'deleted']);

export const isSettled = ({ state }: BatchItem): boolean => SETTLED.has(state);

export function statusOf(item: BatchItem, active: boolean): ItemStatus {
  if (isSettled(item)) return item.state;
  // Nothing moves the items of a run that is over, and nobody is asked.
  if (!active) return 'unfinished';
  return item.state === 'running' && item.current?.status === 'confirm' ? 'confirm' : item.state;
}

/** Where an item stands in the list. One that may still be at work is not put among what is over. */
export function groupOf(item: BatchItem, active: boolean): BatchGroup {
  if (item.unstopped) return 'running';
  const status = statusOf(item, active);
  if (status === 'confirm') return 'confirm';
  if (status === 'running' || status === 'merging') return 'running';
  return status === 'waiting' || status === 'unfinished' ? 'waiting' : 'done';
}

const ORDER: readonly BatchGroup[] = ['confirm', 'running', 'waiting', 'done'];

/** By group, and within one in the order of the snapshot. */
export function groupItems(items: readonly BatchItem[], active: boolean): Array<{ group: BatchGroup; items: BatchItem[] }> {
  return ORDER.map((group) => ({ group, items: items.filter((item) => groupOf(item, active) === group) }))
    .filter((entry) => entry.items.length > 0);
}

export interface BatchCounts {
  done: number;
  running: number;
  waiting: number;
  confirm: number;
  skipped: number;
}

export function countItems(items: readonly BatchItem[], active: boolean): BatchCounts {
  const counts: BatchCounts = { done: 0, running: 0, waiting: 0, confirm: 0, skipped: 0 };
  for (const item of items) {
    const status = statusOf(item, active);
    if (status === 'done' || status === 'carried') counts.done += 1;
    else if (status === 'running' || status === 'merging') counts.running += 1;
    else if (status === 'waiting' || status === 'unfinished') counts.waiting += 1;
    else if (status === 'confirm') counts.confirm += 1;
    else if (status === 'skipped') counts.skipped += 1;
  }
  return counts;
}

/** The sub-threads whose run a stop of the batch takes with it, those that ask something included. */
export const countAtWork = (items: readonly BatchItem[]): number => (
  items.filter((item) => item.state === 'running' || item.state === 'merging').length
);

/** The sub-threads this one still waits for. */
export function blockersOf(item: BatchItem, items: readonly BatchItem[]): number[] {
  const open = new Set(items.filter((other) => !isSettled(other)).map((other) => other.threadId));
  return item.after.filter((threadId) => open.has(threadId));
}
