import { describe, expect, it } from 'vitest';
import { batchResult, dependentsOf, startableItems } from './decideBatch';
import type { RunItem, RunItemState } from './SqliteRunItemRepository';

const item = (threadId: number, state: RunItemState, after: number[] = []): RunItem => ({
  id: threadId, runStepId: 1, seq: threadId, threadId, after, state, reason: null, seenHead: null, fingerprint: 'f', carriedFrom: null, decisionAnswerId: null, endedAt: null,
  createdAt: '2026-01-01',
});
const none = (): boolean => false;
const ids = (items: RunItem[]): number[] => items.map((each) => each.threadId);

describe('startableItems', () => {
  it('starts in order, as many as there is room for', () => {
    const items = [item(1, 'running'), item(2, 'waiting'), item(3, 'waiting')];
    expect(ids(startableItems(items, 2, none))).toEqual([2]);
    expect(ids(startableItems(items, 1, none))).toEqual([]);
  });

  it('counts a merge as at work, and what waits for a person as not', () => {
    expect(ids(startableItems([item(1, 'merging'), item(2, 'waiting')], 1, none))).toEqual([]);
    expect(ids(startableItems([item(1, 'confirm'), item(2, 'waiting')], 1, none))).toEqual([2]);
  });

  it('waits for what it is after to be done or skipped', () => {
    const items = [item(1, 'done'), item(2, 'skipped'), item(3, 'confirm'), item(4, 'waiting', [1, 2]), item(5, 'waiting', [3])];
    expect(ids(startableItems(items, 3, none))).toEqual([4]);
  });

  it('leaves out what is waiting out a refusal', () => {
    expect(ids(startableItems([item(1, 'waiting'), item(2, 'waiting')], 1, (id) => id === 1))).toEqual([2]);
  });
});

describe('dependentsOf', () => {
  it('follows the dependencies, leaving out what is settled', () => {
    const items = [item(1, 'confirm'), item(2, 'waiting', [1]), item(3, 'waiting', [2]), item(4, 'skipped', [1]), item(5, 'waiting')];
    expect(ids(dependentsOf(items, 1))).toEqual([2, 3]);
  });
});

describe('batchResult', () => {
  const title = (threadId: number) => `title ${threadId}`;
  const skipped = (threadId: number, reason: RunItem['reason']): RunItem => ({ ...item(threadId, 'skipped'), reason });

  it('says nothing is in when every sub-thread was skipped, with why each was', () => {
    expect(batchResult([skipped(1, 'child_failed'), skipped(2, 'skipped_with: #1')], title, () => false, () => null)).toEqual({
      summary: '0 merged, 2 skipped\n\n- #1 title 1: skipped (child_failed)\n- #2 title 2: skipped (skipped_with: #1)',
      reason: 'nothing_merged',
    });
  });

  it('says which were taken in, and which of them had a conflict fixed', () => {
    const result = batchResult([item(1, 'done'), skipped(2, null)], title, (each) => each.threadId === 1, () => null);
    expect(result).toEqual({ summary: '1 merged, 1 skipped\n\n- #1 title 1: merged (a conflict was fixed)\n- #2 title 2: skipped', reason: null });
  });

  it('counts what is carried over, and what brought no change, as in', () => {
    expect(batchResult([{ ...item(1, 'done'), reason: 'carried' }], title, () => false, () => null).reason).toBeNull();
    expect(batchResult([{ ...item(1, 'done'), reason: 'no_changes' }], title, () => false, () => null).reason).toBeNull();
  });
});
