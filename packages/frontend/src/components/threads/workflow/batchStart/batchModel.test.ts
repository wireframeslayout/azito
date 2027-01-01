// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { applyStorageScope, countUnsentWork } from '../../../../lib/conversationStorage';
import { loadBatchDraft, saveBatchDraft } from './batchDraft';
import {
  change, EMPTY_SELECTION, leaveOut, requestOf, select, takePrevious, wouldCycle,
  type BatchSelection, type PreviousItem,
} from './batchModel';

const chosen = (...items: [number, ...number[]][]): BatchSelection => ({
  items: items.map(([threadId, ...after]) => ({ threadId, request: null, after })), left: [], maxParallel: null,
});
const previous = (threadId: number, after: number[] = [], request: string | null = `did ${threadId}`): PreviousItem => (
  { threadId, title: `t${threadId}`, state: 'done', request, after }
);

afterEach(() => localStorage.clear());

describe('what waits for what', () => {
  it('refuses a circle, also by way of others', () => {
    const { items } = chosen([1], [2, 1], [3, 2]);
    expect(wouldCycle(items, 1, 3)).toBe(true);
    expect(wouldCycle(items, 1, 1)).toBe(true);
    expect(wouldCycle(items, 3, 1)).toBe(false);
  });

  it('takes away the waiting for one that is left out, and says who waited', () => {
    const { selection, unlinked } = leaveOut(chosen([1], [2, 1], [3, 1, 2]), 1);
    expect(unlinked).toEqual([2, 3]);
    expect(selection.items.map(({ threadId, after }) => [threadId, after])).toEqual([[2, []], [3, [2]]]);
    expect(selection.left.map((item) => item.threadId)).toEqual([1]);
  });
});

describe('one taken out and chosen again', () => {
  it('has what was written and chosen for it, less the waiting for one that is gone', () => {
    let selection = chosen([1], [2], [3, 1, 2]);
    selection = change(selection, 3, { request: 'written', previous: 'redo' });
    selection = leaveOut(selection, 3).selection;
    selection = leaveOut(selection, 2).selection;
    expect(select(selection, 3).items.find((item) => item.threadId === 3))
      .toMatchObject({ request: 'written', previous: 'redo', after: [1] });
  });
});

describe('the batch before', () => {
  it('is taken in with what waited for what, and only what is still there', () => {
    const next = takePrevious(chosen(), [previous(1), previous(2, [1]), previous(3, [1])], new Set([1, 2]));
    expect(next.items.map(({ threadId, after }) => [threadId, after])).toEqual([[1, []], [2, [1]]]);
  });

  it('is not taken in again once left out, and waiting for what was left out is dropped', () => {
    const left = leaveOut(chosen([1], [2, 1]), 1).selection;
    expect(takePrevious(left, [previous(1), previous(2, [1])], new Set([1, 2]))).toBe(left);
  });

  it('does not make a circle with what the person chose', () => {
    const next = takePrevious(chosen([2, 1]), [previous(1, [2]), previous(2)], new Set([1, 2]));
    expect(next.items.map(({ threadId, after }) => [threadId, after])).toEqual([[1, []], [2, [1]]]);
    const kept = takePrevious(select(chosen([2, 3]), 3), [previous(1, [2])], new Set([1, 2, 3]));
    expect(kept.items.map(({ threadId, after }) => [threadId, after])).toEqual([[1, [2]], [2, [3]], [3, []]]);
  });

  it('gives its request where the person wrote none', () => {
    const candidates = [{ threadId: 1, title: 'one', description: 'its text', issueNumber: null, unavailable: null }];
    const item = { threadId: 1, request: null, after: [] };
    expect(requestOf(item, [previous(1)], candidates)).toBe('did 1');
    expect(requestOf(item, [], candidates)).toBe('its text');
    expect(requestOf({ ...item, request: '' }, [previous(1)], candidates)).toBe('');
  });
});

describe('the draft', () => {
  it('is kept for the thread, and removed with the choice', () => {
    const selection = chosen([1]);
    saveBatchDraft(7, selection);
    expect(loadBatchDraft(7)).toEqual(selection);
    saveBatchDraft(7, EMPTY_SELECTION);
    expect(localStorage.length).toBe(0);
  });

  it('is counted as unsent work where a request was written', () => {
    saveBatchDraft(7, chosen([1]));
    expect(countUnsentWork().drafts).toBe(0);
    saveBatchDraft(8, leaveOut(change(chosen([1]), 1, { request: 'written' }), 1).selection);
    expect(countUnsentWork().drafts).toBe(1);
  });

  it('is deleted when the key becomes a read-only one', () => {
    saveBatchDraft(7, chosen([1]));
    applyStorageScope('read');
    expect(loadBatchDraft(7)).toEqual(EMPTY_SELECTION);
  });
});
