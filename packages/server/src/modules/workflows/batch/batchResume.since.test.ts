// Going on from a batch before when something has moved after it was shown: the parent's branch before the batch begins,
// and a sub-thread's worktree while its item waits for its turn. With real git.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowRunRequest } from '@azito/contract';
import { atWork, base, commit, head, parentDir, subDir, work, write } from '../../../app/testing/batchGit';
import {
  assembleWithGit, childRuns, finish, itemOf, parentIs, parentRow, setUpBatch, stateIs, sub, tearDownBatch,
} from '../../../app/testing/batchHarness';
import { asked, execution, fixture, git, harness, newThread, starter } from '../../../app/testing/workflowStartHarness';
import { SessionStepRuntime } from '../steps/runtime/SessionStepRuntime';
import { until } from '../../sessions/testing/sessionHarness';
import type { RunRef } from '../../runs/Run';
import { itemDecisions } from './decideItem';
import { WaitingBatchItems } from './waitingBatchItems';

/** A step of the run's own before the batch, which a person approves. */
const PREPARED = `
name = "prepared"
label = "Prepared"

[target]
many = true

[[steps]]
id = "prep"
skill = "review-skill"
confirm = true

[[steps]]
id = "items"
kind = "threads"
workflow = "look"
after = ["prep"]
`;

beforeEach(async () => {
  await setUpBatch(1);
  base({ 'shared.txt': 'base\n' });
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'prepared.toml'), PREPARED);
  assembleWithGit();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

type Item = NonNullable<WorkflowRunRequest['items']>[number];

const listed = (threadId: number, more: Partial<Item> = {}): Item => ({ threadId, request: `do ${threadId}`, after: [], ...more });
const batchOf = (list: Item[], workflow = 'batch', workspace: 'new' | 'continue' = 'continue') => asked({ workflow, items: list, workspace });
const previewOf = (parent: number, list: Item[]) => starter.preview(parent, batchOf(list));
const resumeOf = async (parent: number, list: Item[], threadId: number) => (
  (await previewOf(parent, list)).batch!.items.find((each) => each.threadId === threadId)!.resume!
);

async function begin(parent: number, list: Item[], workflow = 'batch', workspace: 'new' | 'continue' = 'continue'): Promise<RunRef> {
  const body = batchOf(list, workflow, workspace);
  const preview = await starter.preview(parent, body);
  expect(preview.problems).toEqual([]);
  const run = await starter.start(parent, { ...body, fingerprint: preview.fingerprint!, requestId: randomUUID() });
  return { taskId: parent, runId: run.id };
}

/** A batch of one that has taken its sub-thread in and ended. */
async function takenIn(): Promise<{ parent: number; a: number; dir: string }> {
  const parent = newThread();
  const a = sub(parent, 'a');
  const run = await begin(parent, [listed(a)], 'batch', 'new');
  await work(a, { 'a.txt': 'a\n' });
  await parentIs(run, 'done');
  return { parent, a, dir: parentDir(run) };
}

const rowOf = (run: RunRef, stepId: string) => harness.db.prepare('SELECT id, state FROM run_steps WHERE run_id = ? AND step_id = ?')
  .get(run.runId, stepId) as { id: number; state: string } | undefined;

/** The partner of `prep` has been asked, in the run's worktree. */
async function preparing(run: RunRef): Promise<void> {
  const calls = vi.mocked(SessionStepRuntime.prototype.start).mock.calls;
  await until(() => calls.some(([step]) => step.runId === run.runId && step.stepId === 'prep'), 'prep to be asked');
  const made = harness.db.prepare('SELECT 1 FROM runs WHERE id = ? AND worktree_branch IS NOT NULL');
  await until(() => made.get(run.runId) !== undefined, 'the worktree of the run');
}

async function prepared(run: RunRef): Promise<void> {
  await execution.runner.onEnd(rowOf(run, 'prep')!.id, { outcome: 'done', summary: 'prepared', reason: null, choice: null });
  expect(rowOf(run, 'prep')!.state).toBe('confirm');
}

async function approve(run: RunRef): Promise<void> {
  const rowIds = [rowOf(run, 'prep')!.id];
  await execution.runner.confirm(run, { stepId: 'prep', attempt: 1, rowIds }, { type: 'approve' });
}

const waitingOf = (run: RunRef, threadId: number) => new WaitingBatchItems(harness.db).find(itemOf(run, threadId).id)!;

async function decide(run: RunRef, threadId: number, decision: 'remerge' | 'retry'): Promise<void> {
  const { item, rev } = waitingOf(run, threadId);
  await execution.batch.decide(item.id, { rev, decision, answerId: randomUUID() });
}

const reset = (dir: string): string => {
  git(dir, 'reset', '-q', '--hard', 'HEAD~1');
  return head(dir);
};

describe('the parent\'s branch between what was shown and the batch', { timeout: 180_000 }, () => {
  it('does not count as done what a person has taken off meanwhile, and merges it again when asked', async () => {
    const { parent, a, dir } = await takenIn();
    const run = await begin(parent, [listed(a)], 'prepared');
    await preparing(run);
    await prepared(run);
    reset(dir);
    await approve(run);

    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a)).toMatchObject({ reason: expect.stringContaining('merge_check: carried_missing'), seenHead: head(dir), carriedFrom: null });
    expect(itemDecisions(waitingOf(run, a))).toEqual(['remerge', 'retry', 'skip', 'stop']);
    await decide(run, a, 'remerge');
    await parentIs(run, 'done');
    expect(fs.existsSync(path.join(dir, 'a.txt'))).toBe(true);
    expect(childRuns(a)).toHaveLength(1);
    // The next batch sees what was merged again.
    expect(await resumeOf(parent, [listed(a)], a)).toMatchObject({ verdict: 'carry', changed: [] });
  });

  it('does it again, in the worktree it has, when the person says so', async () => {
    const { parent, a, dir } = await takenIn();
    const run = await begin(parent, [listed(a)], 'prepared');
    await preparing(run);
    await prepared(run);
    reset(dir);
    await approve(run);
    await stateIs(run, a, 'confirm');
    await decide(run, a, 'retry');

    expect(await atWork(a, 2)).toBe(subDir(a));
    await finish(a);
    // The parent is not where the batch takes it to be: a person sees that before anything is merged into it.
    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toBe(`merge_check: parent_moved: ${head(dir)}`);
    await decide(run, a, 'remerge');
    await parentIs(run, 'done');
    expect(fs.existsSync(path.join(dir, 'a.txt'))).toBe(true);
  });

  it('asks a person also when what was merged cannot be read', async () => {
    const { parent, a, dir } = await takenIn();
    const merged = head(dir);
    const run = await begin(parent, [listed(a)], 'prepared');
    await preparing(run);
    await prepared(run);
    reset(dir);
    fs.rmSync(path.join(fixture.project, '.git', 'objects', merged.slice(0, 2), merged.slice(2)), { force: true });
    await approve(run);

    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toContain('merge_check: carried_unreadable');
  });

  it('takes the commits of the run\'s own steps as known', async () => {
    const { parent, a, dir } = await takenIn();
    const added = sub(parent, 'added');
    const run = await begin(parent, [listed(a), listed(added)], 'prepared');
    await preparing(run);
    commit(dir, { 'prep.txt': 'prep\n' });
    await prepared(run);
    await approve(run);

    await work(added, { 'added.txt': 'added\n' });
    await parentIs(run, 'done');
    expect(itemOf(run, a)).toMatchObject({ state: 'done', reason: 'carried' });
    expect(fs.existsSync(path.join(dir, 'added.txt'))).toBe(true);
  });

  it('does not take as known what a person committed while a step waited for its approval', async () => {
    const { parent, a, dir } = await takenIn();
    const added = sub(parent, 'added');
    const run = await begin(parent, [listed(a), listed(added)], 'prepared');
    await preparing(run);
    commit(dir, { 'prep.txt': 'prep\n' });
    await prepared(run);
    commit(dir, { 'mine.txt': 'mine\n' });
    await approve(run);

    await work(added, { 'added.txt': 'added\n' });
    await stateIs(run, added, 'confirm');
    expect(itemOf(run, added).reason).toBe(`merge_check: parent_moved: ${head(dir)}`);
  });
});

/** `takenIn`, with another sub-thread that is at work while `a` waits for its turn. */
async function waitingBehind(change: (dir: string) => void, before: (dir: string) => void = () => undefined) {
  const { parent, a, dir } = await takenIn();
  before(dir);
  const first = sub(parent, 'first');
  const run = await begin(parent, [listed(first), listed(a, { previous: before === reuse ? undefined : 'redo', after: [first] })]);
  await atWork(first);
  change(subDir(a));
  await work(first, { 'first.txt': 'first\n' });
  return { run, a, dir };
}
/** The parent lost the merge: `a` is only to be merged again. */
const reuse = (dir: string): void => void reset(dir);

describe('a sub-thread\'s worktree that changed while its item waited', { timeout: 180_000 }, () => {
  it('is not merged with commits nobody was shown', async () => {
    const { run, a, dir } = await waitingBehind((own) => commit(own, { 'late.txt': 'late\n' }), reuse);

    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toContain('merge_check: sub_changed: head_changed');
    expect(fs.existsSync(path.join(dir, 'late.txt'))).toBe(false);
    await decide(run, a, 'remerge');
    await parentIs(run, 'done');
    expect(fs.existsSync(path.join(dir, 'late.txt'))).toBe(true);
  });

  it.each([
    ['a commit', (own: string) => commit(own, { 'late.txt': 'late\n' }), 'head_changed'],
    ['a file that is not committed', (own: string) => write(own, 'late.txt', 'late\n'), 'uncommitted_changed: 0 -> 1'],
    ['another branch', (own: string) => git(own, 'checkout', '-q', '-b', 'elsewhere'), 'branch_changed: elsewhere'],
  ])('is not gone on in after %s without a person', async (_what, change, reason) => {
    const { run, a } = await waitingBehind(change);

    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toContain(`resume_changed: ${reason}`);
    expect(childRuns(a)).toHaveLength(1);
  });

  it('is gone on in as it is once a person says so', async () => {
    const { run, a } = await waitingBehind((own) => commit(own, { 'late.txt': 'late\n' }));
    await stateIs(run, a, 'confirm');
    await decide(run, a, 'retry');

    await atWork(a, 2);
    await finish(a);
    await parentIs(run, 'done');
    expect(fs.existsSync(path.join(parentDir(run), 'late.txt'))).toBe(true);
  });

  it('is gone on in when as many files are not committed as were shown', async () => {
    const { parent, a } = await takenIn();
    write(subDir(a), 'half.txt', 'half\n');
    const first = sub(parent, 'first');
    const run = await begin(parent, [listed(first), listed(a, { previous: 'redo', after: [first] })]);
    await atWork(first);
    await work(first, { 'first.txt': 'first\n' });

    const own = await atWork(a, 2);
    commit(own, { 'half.txt': 'half\n' });
    await finish(a);
    await parentIs(run, 'done');
    expect(parentRow(run).state).toBe('done');
  });
});

/** A batch of two that took both in, gone on from after a person took both merges off the parent's branch. */
async function bothLost(): Promise<{ run: RunRef; a: number; b: number; dir: string }> {
  const parent = newThread();
  const [a, b] = [sub(parent, 'a'), sub(parent, 'b')];
  const list = [listed(a), listed(b, { after: [a] })];
  const first = await begin(parent, list, 'batch', 'new');
  await work(a, { 'a.txt': 'a\n' });
  await stateIs(first, a, 'done');
  await work(b, { 'b.txt': 'b\n' });
  await parentIs(first, 'done');
  const dir = parentDir(first);
  const run = await begin(parent, [listed(a), listed(b)], 'prepared');
  await preparing(run);
  await prepared(run);
  git(dir, 'reset', '-q', '--hard', 'HEAD~2');
  await approve(run);
  await stateIs(run, a, 'confirm');
  await stateIs(run, b, 'confirm');
  return { run, a, b, dir };
}

describe('two carried sub-threads that the parent has lost', { timeout: 180_000 }, () => {
  it('are each merged again with one answer', async () => {
    const { run, a, b, dir } = await bothLost();
    await decide(run, a, 'remerge');
    await stateIs(run, a, 'done');
    await decide(run, b, 'remerge');

    await parentIs(run, 'done');
    for (const file of ['a.txt', 'b.txt']) expect(fs.existsSync(path.join(dir, file))).toBe(true);
  });

  it('stops the second when a person committed after the first was merged', async () => {
    const { run, a, b, dir } = await bothLost();
    await decide(run, a, 'remerge');
    await stateIs(run, a, 'done');
    commit(dir, { 'mine.txt': 'mine\n' });
    await decide(run, b, 'remerge');

    await stateIs(run, b, 'confirm');
    expect(itemOf(run, b).reason).toBe(`merge_check: parent_moved: ${head(dir)}`);
    expect(fs.existsSync(path.join(dir, 'b.txt'))).toBe(false);
  });
});

describe('a sub-thread whose branch shares its name with a tag', { timeout: 180_000 }, () => {
  it('is gone on in: nothing has changed', async () => {
    const tag = (own: string) => git(own, 'tag', git(own, 'symbolic-ref', 'HEAD').trim().replace('refs/heads/', ''));
    const { run, a } = await waitingBehind(tag);

    await atWork(a, 2);
    await finish(a);
    await parentIs(run, 'done');
    expect(itemOf(run, a).state).toBe('done');
  });
});

describe('a sub-thread whose branch has commits that were not taken in', { timeout: 180_000 }, () => {
  it('is shown as changed, and left to the person', async () => {
    const { parent, a } = await takenIn();
    commit(subDir(a), { 'by-hand.txt': 'mine\n' });

    const preview = await previewOf(parent, [listed(a)]);
    expect(preview.problems.map((found) => found.code)).toEqual(['item_choice_required']);
    expect(await resumeOf(parent, [listed(a)], a)).toMatchObject({ verdict: 'choose', changed: ['committed_since'] });
    expect((await resumeOf(parent, [listed(a, { previous: 'carry' })], a)).verdict).toBe('carry');
  });
});
