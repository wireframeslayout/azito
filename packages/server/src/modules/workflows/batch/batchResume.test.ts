// Starting a batch from the hub and going on from the one before, with real git: what each sub-thread is shown as, and
// what the run that is started does with it.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';
import { atWork, base, commit, head, leftBy, parentDir, subDir, work, write } from '../../../app/testing/batchGit';
import {
  assembleWithGit, childRuns, finish, item, itemOf, itemsOf, items, parentIs, parentRow, setUpBatch, startBatch, stateIs, sub,
  childRow, started, stubborn, tearDownBatch,
} from '../../../app/testing/batchHarness';
import { asked, execution, fixture, git, harness, newThread, starter, threads } from '../../../app/testing/workflowStartHarness';
import { SqliteThreadActivityRepository } from '../../threads/activity/SqliteThreadActivityRepository';
import { ThreadActivity } from '../../threads/activity/ThreadActivity';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { runItemSource } from '../../held-answers/sources/runItemSource';
import { WaitingBatchItems } from './waitingBatchItems';
import { findRunningTasks } from '../../system/generation/activeWork';
import { until } from '../../sessions/testing/sessionHarness';
import type { RunRef } from '../../runs/Run';

beforeEach(async () => {
  await setUpBatch(2);
  base({ 'shared.txt': 'base\n' });
  assembleWithGit();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

type Item = NonNullable<WorkflowRunRequest['items']>[number];

const listed = (threadId: number, more: Partial<Item> = {}): Item => ({ threadId, request: `do ${threadId}`, after: [], ...more });
const batchOf = (list: Item[], workspace: 'new' | 'continue' = 'new') => asked({ workflow: 'batch', items: list, workspace });
const previewOf = (parent: number, list: Item[], workspace: 'new' | 'continue' = 'continue') => starter.preview(parent, batchOf(list, workspace));
const problemsOf = (preview: WorkflowRunPreview) => preview.problems.map((found) => [found.code, found.threadId ?? null]);
const resumeOf = (preview: WorkflowRunPreview, threadId: number) => preview.batch!.items.find((each) => each.threadId === threadId)!.resume!;

async function begin(parent: number, list: Item[], workspace: 'new' | 'continue' = 'continue'): Promise<RunRef> {
  const preview = await previewOf(parent, list, workspace);
  expect(preview.problems).toEqual([]);
  const run = await starter.start(parent, { ...batchOf(list, workspace), fingerprint: preview.fingerprint!, requestId: randomUUID() });
  return { taskId: parent, runId: run.id };
}

const stop = (run: RunRef) => starter.stop(run.taskId, run.runId);

/** A batch of one that has taken its sub-thread in and ended. */
async function takenIn(): Promise<{ parent: number; a: number; run: RunRef }> {
  const parent = newThread();
  const a = sub(parent, 'a');
  const run = await begin(parent, [listed(a)], 'new');
  await work(a, { 'a.txt': 'a\n' });
  await parentIs(run, 'done');
  return { parent, a, run };
}

/** A run of the sub-thread by itself. */
async function alone(threadId: number, files: Record<string, string>, workspace: 'new' | 'continue'): Promise<void> {
  const body = asked({ workflow: 'look', workspace });
  const preview = await starter.preview(threadId, body);
  expect(preview.problems).toEqual([]);
  await starter.start(threadId, { ...body, fingerprint: preview.fingerprint!, requestId: randomUUID() });
  commit(await atWork(threadId, childRuns(threadId).length), files);
  await finish(threadId);
  await until(() => childRuns(threadId).at(-1)!.status === 'review', 'the run of its own to end');
}

describe('going on from a batch that was stopped', { timeout: 180_000 }, () => {
  it('takes over what is in, goes on in the worktree of what was at work, starts the rest, and does so again', async () => {
    const parent = newThread();
    const [a, b, c] = [sub(parent, 'a'), sub(parent, 'b'), sub(parent, 'c')];
    const list = [listed(a), listed(b, { after: [a] }), listed(c, { after: [b] })];
    const first = await begin(parent, list, 'new');
    await work(a, { 'a.txt': 'a\n' });
    await stateIs(first, a, 'done');
    const bDir = await atWork(b);
    write(bDir, 'half.txt', 'half\n');
    await stop(first);

    const preview = await previewOf(parent, list);
    expect(preview.problems).toEqual([]);
    expect(list.map((each) => resumeOf(preview, each.threadId).verdict)).toEqual(['carry', 'continue', 'new']);
    expect(preview.batch!.previous.map((each) => [each.threadId, each.state, each.request])).toEqual([
      [a, 'done', `do ${a}`], [b, 'running', `do ${b}`], [c, 'waiting', `do ${c}`],
    ]);
    expect(resumeOf(preview, b).worktree).toMatchObject({ otherBase: false, commits: 0 });

    const second = await begin(parent, list);
    expect(itemOf(second, a)).toMatchObject({ state: 'done', reason: 'carried', carriedFrom: itemOf(first, a).id });
    expect(await atWork(b, 2)).toBe(bDir);
    expect(childRuns(a)).toHaveLength(1);
    expect(starter.progress(parent, second.runId).steps[0].items!.map((each) => [each.threadId, each.state])).toEqual([
      [a, 'carried'], [b, 'running'], [c, 'waiting'],
    ]);
    await stop(second);

    // What was carried over is carried over again.
    expect(resumeOf(await previewOf(parent, list), a)).toMatchObject({ verdict: 'carry', changed: [] });
    const third = await begin(parent, list);
    // What was left half done in the worktree is there to be committed.
    expect(fs.readFileSync(path.join(await atWork(b, 3), 'half.txt'), 'utf8')).toBe('half\n');
    commit(bDir, { 'b.txt': 'b\n', 'half.txt': 'half\n' });
    await finish(b);
    await work(c, { 'c.txt': 'c\n' });
    await parentIs(third, 'done');
    expect(childRuns(a)).toHaveLength(1);
    for (const file of ['a.txt', 'b.txt', 'half.txt', 'c.txt']) {
      expect(fs.existsSync(path.join(parentDir(third), file))).toBe(true);
    }
    expect(git(parentDir(third), 'log', '--merges', '--oneline').trim().split('\n')).toHaveLength(3);
  });

  it('asks again when the parent\'s branch moved after it was shown, and takes the shown head as the batch\'s', async () => {
    const { parent, a } = await takenIn();
    const preview = await previewOf(parent, [listed(a)]);
    const dir = parentDir({ taskId: parent, runId: childRuns(parent)[0].id });
    commit(dir, { 'mine.txt': 'mine\n' });

    await expect(starter.start(parent, { ...batchOf([listed(a)], 'continue'), fingerprint: preview.fingerprint!, requestId: randomUUID() }))
      .rejects.toMatchObject({ status: 409, code: 'workflow_changed' });
    const now = await previewOf(parent, [listed(a)]);
    expect(resumeOf(now, a)).toMatchObject({ verdict: 'carry', laterCommits: 1 });
    const run = await begin(parent, [listed(a)]);
    await parentIs(run, 'done');
    expect(harness.db.prepare('SELECT batch_head AS head FROM run_steps WHERE run_id = ?').get(run.runId)).toEqual({ head: head(dir) });
  });

  it('shows a changed request, carries it over all the same, and does it again when asked', async () => {
    const { parent, a } = await takenIn();
    const changed = listed(a, { request: 'something else' });

    expect(resumeOf(await previewOf(parent, [changed]), a)).toMatchObject({ verdict: 'carry', changed: ['fingerprint'] });
    expect(resumeOf(await previewOf(parent, [{ ...changed, previous: 'redo' }]), a)).toMatchObject({ verdict: 'continue' });
    const run = await begin(parent, [{ ...changed, previous: 'redo' }]);
    commit(await atWork(a, 2), { 'again.txt': 'again\n' });
    await finish(a);
    await parentIs(run, 'done');
    expect(fs.existsSync(path.join(parentDir(run), 'again.txt'))).toBe(true);
  });

  it('only merges again what a person took off the parent\'s branch', async () => {
    const { parent, a } = await takenIn();
    const dir = parentDir({ taskId: parent, runId: childRuns(parent)[0].id });
    git(dir, 'reset', '-q', '--hard', 'HEAD~1');

    const preview = await previewOf(parent, [listed(a)]);
    expect(resumeOf(preview, a)).toMatchObject({ verdict: 'merge', changed: ['merge_missing'] });
    const run = await begin(parent, [listed(a)]);
    await parentIs(run, 'done');
    expect(childRuns(a)).toHaveLength(1);
    expect(fs.existsSync(path.join(dir, 'a.txt'))).toBe(true);
    expect(itemOf(run, a)).toMatchObject({ state: 'done', reason: null });
  });

  it('only merges again, without running it, what has nothing uncommitted but the accepted leftovers', async () => {
    const { parent, a } = await takenIn();
    const dir = parentDir({ taskId: parent, runId: childRuns(parent)[0].id });
    git(dir, 'reset', '-q', '--hard', 'HEAD~1');
    write(subDir(a), 'a.pyc', 'x');
    expect(resumeOf(await previewOf(parent, [listed(a)]), a).verdict).toBe('continue');
    leftBy(a, ['a.pyc']);

    expect(resumeOf(await previewOf(parent, [listed(a)]), a)).toMatchObject({ verdict: 'merge' });
    const run = await begin(parent, [listed(a)]);
    await parentIs(run, 'done');
    expect(childRuns(a)).toHaveLength(1);
    expect(itemOf(run, a)).toMatchObject({ state: 'done', reason: null });
  });

  it('says on the parent what a sub-thread left out, on its item, in the step\'s summary, and once carried over', async () => {
    const parent = newThread();
    const a = sub(parent, 'a');
    const run = await begin(parent, [listed(a)], 'new');
    const dir = await atWork(a);
    write(dir, 'new_source.py', 'x');
    commit(dir, { 'a.txt': 'a\n' });
    leftBy(a, ['new_source.py']);
    await finish(a);
    await parentIs(run, 'done');
    const left = { total: 1, names: ['new_source.py'] };
    const itemsShown = () => starter.progress(parent, run.runId).steps[0].items!;
    expect(itemsShown()[0].left).toEqual(left);
    expect(starter.progress(parent, run.runId).steps[0].partners[0].summary).toContain('1 file(s) were not committed when it pushed: "new_source.py"');
    const again = await begin(parent, [listed(a)]);
    await parentIs(again, 'done');
    expect(starter.progress(parent, again.runId).steps[0].items![0]).toMatchObject({ state: 'carried', left });
  });

  it('has the person choose for a sub-thread that has been run by itself since', async () => {
    const { parent, a } = await takenIn();
    await alone(a, { 'later.txt': 'later\n' }, 'continue');

    const preview = await previewOf(parent, [listed(a)]);
    expect([problemsOf(preview), preview.fingerprint]).toEqual([[['item_choice_required', a]], null]);
    expect(resumeOf(preview, a)).toMatchObject({ verdict: 'choose', changed: ['ran_since', 'committed_since'], worktree: { commits: 1 } });
    expect(resumeOf(await previewOf(parent, [listed(a, { previous: 'carry' })]), a).verdict).toBe('carry');
    expect(resumeOf(await previewOf(parent, [listed(a, { previous: 'redo' })]), a).verdict).toBe('continue');
  });

  it('adds a sub-thread the batch before did not have, and leaves out what is not listed', async () => {
    const { parent, a } = await takenIn();
    const added = sub(parent, 'added');
    const preview = await previewOf(parent, [listed(added)]);

    expect([preview.problems, resumeOf(preview, added).verdict]).toEqual([[], 'new']);
    const run = await begin(parent, [listed(added)]);
    await work(added, { 'added.txt': 'added\n' });
    await parentIs(run, 'done');
    expect(itemsOf(run).map((each) => each.threadId)).toEqual([added]);
    expect(childRuns(a)).toHaveLength(1);
  });

  it('goes on as it was shown after a restart of the hub', async () => {
    const { parent, a } = await takenIn();
    const added = sub(parent, 'added');
    const run = await begin(parent, [listed(a), listed(added, { after: [a] })]);
    assembleWithGit();
    await execution.recover();

    await work(added, { 'added.txt': 'added\n' });
    await parentIs(run, 'done');
    expect(itemOf(run, a).reason).toBe('carried');
    expect([childRuns(a).length, childRuns(added).length]).toEqual([1, 1]);
  });

  it('holds nothing when a sub-thread was started by itself after the batch was shown', async () => {
    const parent = newThread();
    const a = sub(parent, 'a');
    const body = asked({ workflow: 'look' });
    const shown = await starter.preview(a, body);
    await starter.start(a, { ...body, fingerprint: shown.fingerprint!, requestId: randomUUID() });
    const run = await startBatch(parent, [item(a)]);

    await parentIs(run, 'confirm');
    expect(parentRow(run).reason).toContain(`item_run_active: #${a}`);
    expect(itemsOf(run)).toEqual([]);
  });

  /** The mark on the item's attempts that a run of it was not seen to have stopped. */
  const mark = (run: RunRef, threadId: number): void => {
    harness.db.prepare('UPDATE run_item_attempts SET stop_pending = 1 WHERE item_id = ?').run(itemOf(run, threadId).id);
  };
  const marked = (run: RunRef, threadId: number): number => (harness.db.prepare(
    'SELECT COUNT(*) AS n FROM run_item_attempts WHERE item_id = ? AND stop_pending = 1',
  ).get(itemOf(run, threadId).id) as { n: number }).n;

  it('is not started while the batch before is not known to be over with a sub-thread', async () => {
    const { parent, a, run } = await takenIn();
    mark(run, a);
    // Nor is the partner of its step seen to have stopped.
    harness.db.prepare('UPDATE run_steps SET stop_pending = 1 WHERE id = ?').run(childRow(a).id);

    expect(problemsOf(await previewOf(parent, [listed(sub(parent, 'b'))]))).toContainEqual(['previous_batch_unsettled', a]);
  });

  it('is started over a mark left behind once the run is seen to have stopped', async () => {
    const { parent, run, a } = await takenIn();
    mark(run, a);

    expect((await previewOf(parent, [listed(sub(parent, 'b'))])).problems).toEqual([]);
  });

  it('goes on from a batch that skipped a sub-thread which had not been seen to stop', async () => {
    const parent = newThread();
    const a = sub(parent, 'a');
    const run = await begin(parent, [listed(a)], 'new');
    await started(a);
    stubborn.add(childRow(a).id);
    await expect(starter.stop(a, childRuns(a)[0].id)).rejects.toMatchObject({ code: 'steps_still_running' });
    await stateIs(run, a, 'confirm');
    const source = runItemSource({ waiting: new WaitingBatchItems(harness.db), batch: execution.batch });
    const { rev } = source.read(String(itemOf(run, a).id))!;
    await source.answer(String(itemOf(run, a).id), { rev, answer: { action: 'skip' }, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL });
    await until(() => marked(run, a) === 1, 'the batch to have found the sub-thread not stopped');
    // It stops, and a person's second stop sees it: the batch need not ask again.
    stubborn.clear();
    await starter.stop(a, childRuns(a)[0].id);
    await parentIs(run, 'done');

    expect(marked(run, a)).toBe(0);
    expect((await previewOf(parent, [listed(a)])).problems).toEqual([]);
  });
});

describe('a sub-thread with a worktree of a run of its own', { timeout: 180_000 }, () => {
  it('is gone on with only when the person says so, with what that brings in', async () => {
    const parent = newThread();
    const a = sub(parent, 'a');
    git(fixture.project, 'checkout', '-q', '-b', 'side');
    commit(fixture.project, { 'side.txt': 'side\n' });
    git(fixture.project, 'checkout', '-q', 'main');
    const body = asked({ workflow: 'look', baseBranch: 'side' });
    const shown = await starter.preview(a, body);
    await starter.start(a, { ...body, fingerprint: shown.fingerprint!, requestId: randomUUID() });
    commit(await atWork(a), { 'own.txt': 'own\n' });
    await finish(a);
    await until(() => childRuns(a)[0].status === 'review', 'the run of its own to end');

    const preview = await previewOf(parent, [listed(a)], 'new');
    expect(problemsOf(preview)).toEqual([['item_previous_worktree', a]]);
    const chosen = await previewOf(parent, [listed(a, { previous: 'continue' })], 'new');
    expect(chosen.problems).toEqual([]);
    expect(resumeOf(chosen, a)).toMatchObject({ verdict: 'continue', worktree: { baseBranch: 'side', otherBase: true, commits: 2 } });

    const run = await begin(parent, [listed(a, { previous: 'continue' })], 'new');
    commit(await atWork(a, 2), { 'more.txt': 'more\n' });
    await finish(a);
    await parentIs(run, 'done');
    for (const file of ['side.txt', 'own.txt', 'more.txt']) expect(fs.existsSync(path.join(parentDir(run), file))).toBe(true);
  });
});

describe('what is seen of a batch', { timeout: 180_000 }, () => {
  it('names the batch and its sub-threads among what runs, and keeps what became of each on the parent', async () => {
    const parent = newThread();
    const [a, b] = [sub(parent, 'a'), sub(parent, 'b')];
    const run = await begin(parent, [listed(a), listed(b)], 'new');
    await atWork(a);
    await atWork(b);
    const lines = await findRunningTasks(harness.db);
    expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^batch \\(sub-threads #${a}, #${b}\\) of thread ${parent} `)));
    expect(lines).toContainEqual(expect.stringContaining(`workflow of thread ${a} "a" (part of the batch of thread ${parent}`));

    await work(a, { 'shared.txt': 'from a\n' });
    await stateIs(run, a, 'done');
    await starter.stop(b, childRuns(b)[0].id);
    await stateIs(run, b, 'confirm');
    items().setState(itemOf(run, b).id, 'skipped', 'child_failed');

    const activity = new ThreadActivity(new SqliteThreadActivityRepository(harness.db), () => []);
    const events = activity.list(parent, { limit: 200 }).events.filter((event) => event.kind === 'batch_item');
    expect(events.map((event) => [event.threadId, event.outcome]).sort()).toEqual([[a, 'merged'], [b, 'skipped']]);
    expect(threads.find(a)!.parentId).toBe(parent);
  });
});
