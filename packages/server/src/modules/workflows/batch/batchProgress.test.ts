// What a screen is told of the sub-threads of a batch, and of each sub-thread in the list of threads.
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  childRow, childRuns, finish, item, itemOf, merge, parentIs, parentRow, setUpBatch, startBatch, started, stateIs, stubborn, sub,
  tearDownBatch,
} from '../../../app/testing/batchHarness';
import { execution, fixture, harness, newThread, starter } from '../../../app/testing/workflowStartHarness';
import { until } from '../../sessions/testing/sessionHarness';
import type { RunRef } from '../../runs/Run';
import { SqliteThreadViewRepository } from '../../threads/SqliteThreadViewRepository';

beforeEach(() => setUpBatch(2));
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

const progress = (run: RunRef) => starter.progress(run.taskId, run.runId);
const itemsShown = (run: RunRef) => progress(run).steps[0].items!;
const shownOf = (run: RunRef, threadId: number) => itemsShown(run).find((each) => each.threadId === threadId)!;
const views = () => new SqliteThreadViewRepository(harness.db);
const batchOf = (threadId: number) => views().find(threadId)!.batch;

const threeOf = () => {
  const parent = newThread();
  return { parent, a: sub(parent, 'a'), b: sub(parent, 'b'), c: sub(parent, 'c') };
};

describe('the progress of a batch', { timeout: 120_000 }, () => {
  it('says where each sub-thread is, and what it waits for', async () => {
    const { parent, a, b, c } = threeOf();
    const run = await startBatch(parent, [item(a), item(b), item(c, [a])]);
    await started(a);
    await started(b);
    await until(() => shownOf(run, a).current !== null, 'the step of the first sub-thread');

    expect(progress(run).workflowName).toBe('batch');
    expect(shownOf(run, a)).toMatchObject({
      state: 'running', current: { label: 'look', status: 'running' }, waitingItem: null, unstopped: false, archived: false,
    });
    expect(shownOf(run, c)).toMatchObject({ state: 'waiting', current: null, after: [a] });
    expect(batchOf(a)).toEqual({ parentThreadId: parent, runId: run.runId, held: true, state: 'running' });
    expect(batchOf(c)).toEqual({ parentThreadId: parent, runId: run.runId, held: true, state: 'waiting' });
    expect(batchOf(parent)).toBeNull();
  });

  it('points at the confirmation of the sub-thread’s own step, and at the batch’s question', async () => {
    fs.appendFileSync(path.join(fixture.root, 'workflows', 'look.toml'), 'confirm = true\n');
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b)]);
    await started(a);
    await started(b);
    await execution.runner.onEnd(childRow(a).id, { outcome: 'done', summary: 'seen', reason: null, choice: null });
    await until(() => shownOf(run, a).current?.status === 'confirm', 'the confirmation');
    expect(shownOf(run, a).waitingItem).toEqual({ source: 'run_step', id: String(childRow(a).id) });

    await starter.stop(b, childRuns(b)[0].id);
    await stateIs(run, b, 'confirm');
    expect(shownOf(run, b).waitingItem).toEqual({ source: 'run_item', id: String(itemOf(run, b).id) });
    expect(batchOf(b)).toEqual({ parentThreadId: parent, runId: run.runId, held: true, state: 'confirm' });
  });

  it('marks what is not known to have stopped, and nothing once all has', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    stubborn.add(childRow(a).id);
    await expect(starter.stop(parent, run.runId)).rejects.toMatchObject({ code: 'steps_still_running' });
    expect(shownOf(run, a).unstopped).toBe(true);

    stubborn.clear();
    await starter.stop(parent, run.runId);
    await until(() => !shownOf(run, a).unstopped, 'all stopped');
    expect(shownOf(run, a).waitingItem).toBeNull();
  });

  it('shows no commit for one that had nothing to take in, also once carried over', async () => {
    const { parent, a } = threeOf();
    merge.results = [{ type: 'merged', commit: 'abc', note: 'no_changes' }];
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await finish(a);
    await parentIs(run, 'done');
    expect(shownOf(run, a)).toMatchObject({ state: 'done', reason: 'no_changes', mergedCommit: null });
  });

  it('keeps what became of a sub-thread until it has a run of its own, and lists an archived or deleted one', async () => {
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b)]);
    await started(a);
    await started(b);
    await finish(a);
    await finish(b);
    await parentIs(run, 'done');
    expect(batchOf(a)).toEqual({ parentThreadId: parent, runId: run.runId, held: false, state: 'done' });
    expect(childRuns(a)).toHaveLength(1);

    harness.db.prepare("INSERT INTO runs (task_id, number, status, engine, started_at) VALUES (?, 2, 'open', 'legacy', datetime('now'))").run(a);
    expect(batchOf(a)).toBeNull();

    harness.db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(a);
    harness.db.prepare('DELETE FROM tasks WHERE id = ?').run(b);
    expect(shownOf(run, a)).toMatchObject({ state: 'done', archived: true });
    expect(shownOf(run, b)).toMatchObject({ state: 'deleted', title: 'b', run: null, waitingItem: null });
    expect(parentRow(run).state).toBe('done');
  });
});
