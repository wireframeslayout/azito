// The hub as it is put together: with no way to merge, a batch that got as far as a run carries nothing out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { item, itemsOf, parentIs, parentRow, setUpBatch, startBatch, sub, tearDownBatch } from '../../../app/testing/batchHarness';
import { attach, execution, newThread } from '../../../app/testing/workflowStartHarness';

beforeEach(() => setUpBatch());
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

describe('a hub without a merge', { timeout: 120_000 }, () => {
  it('holds no sub-thread and leaves the step to a person', async () => {
    execution.close();
    attach();
    const parent = newThread();
    const run = await startBatch(parent, [item(sub(parent, 'a'))]);

    await parentIs(run, 'confirm');
    expect(parentRow(run).reason).toBe('start_failed: batch_not_available');
    expect(itemsOf(run)).toEqual([]);
    expect(execution.batch).toBeNull();
  });
});
