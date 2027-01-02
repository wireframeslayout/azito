// A batch from end to end with git doing the merges: conflicts and their fix, what a person answers, and a hub that goes away.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  atWork, base, commit, head, leftBy, parentDir, parentsOf, read, subDir, work, write,
} from '../../../app/testing/batchGit';
import {
  assembleWithGit, childRow, childRuns, finish, gitMerge, item, itemOf, items, itemsOf, parentIs, parentRow, setUpBatch,
  startBatch, stateIs, states, sub, tearDownBatch,
} from '../../../app/testing/batchHarness';
import { execution, fixture, git, harness, newThread, starter, WORKFLOW } from '../../../app/testing/workflowStartHarness';
import { runItemSource } from '../../held-answers/sources/runItemSource';
import { GitMerge } from '../../git/GitMerge';
import { SqliteThreadActivityRepository } from '../../threads/activity/SqliteThreadActivityRepository';
import { ThreadActivity } from '../../threads/activity/ThreadActivity';
import type { RunRef } from '../../runs/Run';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { until } from '../../sessions/testing/sessionHarness';
import type { BatchMerge } from './BatchMerge';
import type { ItemDecision } from './decideItem';
import type { MergePort, MergeSubject } from './MergePort';
import { WaitingBatchItems } from './waitingBatchItems';

const ONE_STEP_FIX = `
name = "merge-fix"
label = "Fix"
standalone = false

[input]
kind = "request"
label = "request"
required = true

[[steps]]
id = "fix"
skill = "review-skill"
`;

const fixWorkflow = (content: string): void => fs.writeFileSync(path.join(fixture.root, 'workflows', 'merge-fix.toml'), content);

beforeEach(async () => {
  await setUpBatch(3);
  base({ 'shared.txt': 'base\n', 'other.txt': 'base\n' });
  fixWorkflow(ONE_STEP_FIX);
  assembleWithGit();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

const source = () => runItemSource({ waiting: new WaitingBatchItems(harness.db), batch: execution.batch });
const shownOf = (run: RunRef, threadId: number) => source().read(String(itemOf(run, threadId).id))!;

async function answer(run: RunRef, threadId: number, action: ItemDecision): Promise<void> {
  const { itemId, rev } = shownOf(run, threadId);
  await source().answer(itemId, { rev, answer: { action }, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL });
}

const threeOf = () => {
  const parent = newThread();
  const [a, b, c] = [sub(parent, 'a'), sub(parent, 'b'), sub(parent, 'c')];
  return { parent, a, b, c };
};

const attemptsOf = (run: RunRef, threadId: number) => items().attempts(itemOf(run, threadId).id);
const mergeCommits = (dir: string): string[] => git(dir, 'rev-list', '--merges', 'HEAD').split('\n').filter((line) => line !== '');
const requestOf = (runId: number): string => {
  const { content } = harness.db.prepare('SELECT content FROM run_snapshots WHERE run_id = ?').get(runId) as { content: string };
  return (JSON.parse(content) as { target: { task: { description: string } } }).target.task.description;
};

/** What the fix run does: it takes the commit it was asked to into its branch, and resolves what conflicts. */
async function resolveFix(run: RunRef, threadId: number, resolved: Record<string, string>): Promise<void> {
  const dir = await atWork(threadId, 2);
  const into = attemptsOf(run, threadId)[0].mergeInto!;
  expect(() => git(dir, 'merge', '--no-edit', into)).toThrow();
  commit(dir, resolved, 'resolved');
  await finish(threadId);
}

/** `a` is in, and `b`, which changed the same file, has conflicted: its fix is at work. */
async function conflicted(bFiles: Record<string, string> = { 'shared.txt': 'b\n' }) {
  const threads = threeOf();
  const { parent, a, b } = threads;
  const run = await startBatch(parent, [item(a), item(b), item(threads.c)]);
  await atWork(a);
  await atWork(b);
  await atWork(threads.c);
  await work(a, { 'shared.txt': 'a\n' });
  await stateIs(run, a, 'done');
  await work(b, bFiles);
  await until(() => attemptsOf(run, b).length === 2 && childRuns(b).length === 2, 'the fix of b');
  return { ...threads, run };
}

describe('a batch whose merges are made by git', { timeout: 180_000 }, () => {
  it('takes in two that end at once, one after the other', async () => {
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b)]);
    commit(await atWork(a), { 'a.txt': 'a\n' });
    commit(await atWork(b), { 'b.txt': 'b\n' });

    await Promise.all([finish(a), finish(b)]);
    await parentIs(run, 'done');

    const dir = parentDir(run);
    expect(mergeCommits(dir)).toHaveLength(2);
    expect(parentsOf(dir)[0]).toBe(mergeCommits(dir)[1]);
    expect([read(dir, 'a.txt').trim(), read(dir, 'b.txt').trim()]).toEqual(['a', 'b']);
  });

  it('has a conflict fixed by one more run, while the others go on, and takes it in', async () => {
    const { run, b, c } = await conflicted();
    const fix = childRuns(b)[1];
    expect(attemptsOf(run, b)[1].kind).toBe('fix');
    expect(subDir(b, 1)).toBe(subDir(b, 0));
    expect(requestOf(fix.id)).toContain(attemptsOf(run, b)[0].mergeInto!);
    expect(requestOf(fix.id)).toContain('"shared.txt"');

    await work(c, { 'c.txt': 'c\n' });
    await stateIs(run, c, 'done');
    await resolveFix(run, b, { 'shared.txt': 'a and b\n' });
    await parentIs(run, 'done');

    expect(read(parentDir(run), 'shared.txt').trim()).toBe('a and b');
    expect(parentRow(run).summary).toContain('3 merged, 0 skipped');
    const activity = new ThreadActivity(new SqliteThreadActivityRepository(harness.db), () => []);
    const outcomes = activity.list(run.taskId, { limit: 200 }).events.flatMap((event) => (event.kind === 'batch_item' ? [event.outcome] : []));
    expect(outcomes.filter((outcome) => outcome === 'conflict')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === 'merged')).toHaveLength(itemsOf(run).length);
  });

  it('asks a person at the second conflict, and takes it in once they have resolved it another way', async () => {
    const { run, b, c } = await conflicted({ 'shared.txt': 'b\n', 'other.txt': 'b\n' });
    await work(c, { 'other.txt': 'c\n' });
    await stateIs(run, c, 'done');
    await resolveFix(run, b, { 'shared.txt': 'a and b\n' });
    await stateIs(run, b, 'confirm');
    expect(itemOf(run, b).reason).toBe('merge_conflict');
    const dir = parentDir(run);
    const before = head(dir);
    expect(await source().detail(shownOf(run, b).itemId)).toMatchObject({
      merge: { parent: { path: dir }, sub: { path: subDir(b) }, knownHead: before, seenHead: null },
    });
    expect(shownOf(run, b).choices.map((choice) => choice.id)).toEqual(['remerge', 'retry', 'skip', 'stop']);

    await answer(run, b, 'remerge');
    await until(() => itemOf(run, b).state === 'confirm' && attemptsOf(run, b)[1].mergeInto === before, 'the merge to conflict again');
    expect(itemOf(run, b).reason).toBe('merge_conflict');
    expect(head(dir)).toBe(before);
    expect(childRuns(b)).toHaveLength(2);

    expect(() => git(subDir(b), 'merge', '--no-edit', before)).toThrow();
    commit(subDir(b), { 'other.txt': 'b and c\n' }, 'by hand');
    await answer(run, b, 'remerge');
    await parentIs(run, 'done');
    expect(read(dir, 'other.txt').trim()).toBe('b and c');
  });

  it('asks a person where the fix did not take the commit in, and merges as usual when asked again', async () => {
    const { run, b } = await conflicted();
    await atWork(b, 2);
    await finish(b);
    await stateIs(run, b, 'confirm');
    expect(itemOf(run, b).reason).toBe(`merge_check: fix_without_merge: ${attemptsOf(run, b)[0].mergeInto}`);

    await answer(run, b, 'remerge');
    await until(() => itemOf(run, b).reason === 'merge_conflict', 'the merge itself to say');
  });

  it('runs the fix again, not the work, once a person has moved the file that stood in its way', async () => {
    const threads = threeOf();
    const { parent, a, b } = threads;
    const run = await startBatch(parent, [item(a), item(b), item(threads.c)]);
    await atWork(a);
    const dir = await atWork(b);
    await atWork(threads.c);
    await work(a, { 'shared.txt': 'a\n', 'cache.log': 'tracked\n' });
    await stateIs(run, a, 'done');
    write(dir, 'cache.log', 'left over\n');
    leftBy(b, ['cache.log']);
    await work(b, { 'shared.txt': 'b\n' });
    await until(() => childRuns(b).length === 2, 'the fix of b');
    await atWork(b, 2);
    await finish(b);
    await stateIs(run, b, 'confirm');
    expect(itemOf(run, b).reason).toContain('fix_blocked_by_untracked: cache.log');

    fs.rmSync(path.join(dir, 'cache.log'));
    await answer(run, b, 'retry');
    await until(() => childRuns(b).length === 3, 'the fix of b again');
    expect(attemptsOf(run, b).map((attempt) => attempt.kind)).toEqual(['work', 'fix', 'fix']);
    expect(requestOf(childRuns(b)[2].id)).toContain('Files that conflicted');
    const again = await atWork(b, 3);
    expect(() => git(again, 'merge', '--no-edit', attemptsOf(run, b)[0].mergeInto!)).toThrow();
    commit(again, { 'shared.txt': 'both\n' }, 'resolved');
    await finish(b);
    await stateIs(run, b, 'done');
  });

  it('stops the fix at its plan, and leaves the parent alone when a person declines it', async () => {
    fixWorkflow(WORKFLOW.replace('name = "flow"', 'name = "merge-fix"\nstandalone = false'));
    const { run, b } = await conflicted();
    const before = head(parentDir(run));
    await atWork(b, 2);
    await finish(b);
    await until(() => (harness.db.prepare('SELECT state FROM run_steps WHERE id = ?').get(childRow(b).id) as { state: string }).state === 'confirm',
      'the plan to wait for a person');

    await starter.stop(b, childRuns(b)[1].id);
    await stateIs(run, b, 'confirm');

    expect(itemOf(run, b).reason).toBe('child_stopped');
    expect(head(parentDir(run))).toBe(before);
  });

  it('stops everything while a fix is at work', async () => {
    const { run, b, c } = await conflicted();
    await atWork(b, 2);
    commit(await atWork(c), { 'c.txt': 'c\n' });
    await execution.runner.stop(run);

    await until(() => itemsOf(run).every((each) => each.endedAt !== null), 'the sub-threads to be let go of');
    expect(childRuns(b).map((each) => each.status)).toEqual(['review', 'failed']);
    expect(childRuns(c)[0].status).toBe('failed');
    expect(mergeCommits(parentDir(run))).toHaveLength(1);
  });

  it('accepts the commit of a person that it showed, and no other', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    await atWork(a);
    const mine = commit(parentDir(run), { 'mine.txt': 'mine\n' });
    await work(a, { 'a.txt': 'a\n' });
    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toBe(`merge_check: parent_moved: ${mine}`);
    expect(itemOf(run, a).seenHead).toBe(mine);

    const next = commit(parentDir(run), { 'more.txt': 'more\n' });
    await answer(run, a, 'remerge');
    await until(() => itemOf(run, a).seenHead === next && itemOf(run, a).state === 'confirm', 'to be asked about the newer commit');
    await answer(run, a, 'remerge');
    await parentIs(run, 'done');

    expect(parentsOf(parentDir(run))[0]).toBe(next);
  });

  it('does not skip an item while the parent is in the middle of a merge', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    write(await atWork(a), 'left.txt', 'not committed\n');
    await finish(a);
    await stateIs(run, a, 'confirm');
    const gitDir = git(parentDir(run), 'rev-parse', '--absolute-git-dir').trim();
    write(gitDir, 'MERGE_HEAD', `${head(parentDir(run))}\n`);

    await expect(answer(run, a, 'skip')).rejects.toMatchObject({ code: 'merge_in_progress' });
    expect(itemOf(run, a).state).toBe('confirm');

    fs.rmSync(path.join(gitDir, 'MERGE_HEAD'));
    await answer(run, a, 'skip');
    await parentIs(run, 'done');
    expect(read(subDir(a), 'left.txt')).toBe('not committed\n');
  });

  it('asks about an item whose dependency was deleted, and starts it without it', async () => {
    const { parent, a, b, c } = threeOf();
    const run = await startBatch(parent, [item(a), item(b, [a]), item(c, [b])]);
    await atWork(a);
    harness.db.prepare('DELETE FROM tasks WHERE id = ?').run(b);
    await work(a, { 'a.txt': 'a\n' });

    await stateIs(run, c, 'confirm');
    expect(itemOf(run, c).reason).toBe(`dependency_gone: #${b}`);
    await answer(run, c, 'retry');
    await atWork(c);
    expect(states(run)).toEqual(['done', 'running']);
  });
});

describe('a sub-thread whose push step had nothing to do', { timeout: 180_000 }, () => {
  it('is done without asking a person, and its row says it brought no change', async () => {
    fs.appendFileSync(path.join(fixture.root, 'workflows', 'look.toml'), 'verify = "push"\n');
    const parent = newThread();
    const a = sub(parent, 'a');
    const run = await startBatch(parent, [item(a)]);
    await atWork(a);
    await finish(a);
    await stateIs(run, a, 'done');
    expect(itemOf(run, a).reason).toBe('no_changes');
    expect(harness.db.prepare('SELECT state, push_check AS pushCheck FROM run_steps WHERE id = ?').get(childRow(a).id))
      .toEqual({ state: 'done', pushCheck: 'verified' });
  });
});

describe('a merge whose git has not been seen to end', { timeout: 180_000 }, () => {
  it('keeps the sub-thread held, merges nothing else, and does not let a stop let go of it', async () => {
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b)]);
    await atWork(a);
    await atWork(b);
    let atWorkStill = true;
    const quiet = GitMerge.prototype.waitUntilQuiet;
    vi.spyOn(GitMerge.prototype, 'waitUntilQuiet').mockImplementation(async function wait(this: GitMerge, ms) {
      return atWorkStill ? 'running' : quiet.call(this, ms);
    });
    await work(a, { 'a.txt': 'a\n' });
    await until(() => itemOf(run, a).reason?.startsWith('git_still_running') === true, 'the merge to be unsettled');
    await work(b, { 'b.txt': 'b\n' });
    await until(() => parentRow(run).reason?.includes(`waiting_to_stop: #${a} (git_still_running`) === true, 'the step to say so');
    expect(states(run)).toEqual(['merging', 'running']);
    expect(attemptsOf(run, a)[0].endedAt).toBeNull();

    await expect(execution.runner.stop(run)).resolves.not.toEqual([]);
    expect(itemOf(run, a).endedAt).toBeNull();
    expect(new SqliteRunRepository(harness.db).batchOwner(a)).toBe(parent);
    expect(mergeCommits(parentDir(run))).toHaveLength(0);

    atWorkStill = false;
    await until(() => itemsOf(run).every((each) => each.endedAt !== null), 'the batch to be let go of');
  });

  it('is looked at again, and the batch goes on once it has ended', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    await atWork(a);
    const spy = vi.spyOn(GitMerge.prototype, 'waitUntilQuiet').mockResolvedValue('running');
    await work(a, { 'a.txt': 'a\n' });
    await until(() => itemOf(run, a).reason?.startsWith('git_still_running') === true, 'the merge to be unsettled');

    spy.mockRestore();
    await parentIs(run, 'done');
    expect(mergeCommits(parentDir(run))).toHaveLength(1);
  });
});

describe('a batch whose sub-threads move a submodule', { timeout: 180_000 }, () => {
  const allowFiles = ['-c', 'protocol.file.allow=always'];

  it('takes in two in a row although the parent\'s checkout stays behind', async () => {
    const dep = path.join(fixture.root, 'dep');
    fs.mkdirSync(dep);
    git(dep, 'init', '-q', '-b', 'main');
    const first = commit(dep, { 'lib.txt': '1\n' });
    git(fixture.project, ...allowFiles, 'submodule', 'add', '-q', dep, 'dep');
    git(fixture.project, 'commit', '-q', '-m', 'dep');
    const second = commit(dep, { 'lib.txt': '2\n' });
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b, [a])]);
    await atWork(a);
    git(parentDir(run), ...allowFiles, 'submodule', 'update', '-q', '--init');

    const moved = await atWork(a);
    git(moved, 'update-index', '--cacheinfo', `160000,${second},dep`);
    git(moved, 'commit', '-q', '-m', 'move dep');
    await finish(a);
    await stateIs(run, a, 'done');
    expect(head(path.join(parentDir(run), 'dep'))).toBe(first);

    await work(b, { 'b.txt': 'b\n' });
    await parentIs(run, 'done');
    expect(git(parentDir(run), 'ls-tree', 'HEAD', 'dep')).toContain(second);
  });
});

describe('a hub that goes away while it merges', { timeout: 180_000 }, () => {
  /** A hub whose merge gets as far as `upTo` says, and is heard of no more. */
  function goesAway(upTo: (real: BatchMerge, subject: MergeSubject) => Promise<unknown>): () => boolean {
    const real = gitMerge();
    let reached = false;
    const port: MergePort = {
      merge: async (subject) => {
        await upTo(real, subject);
        reached = true;
        return new Promise(() => {});
      },
      inspect: (subject) => real.inspect(subject),
      parentInOperation: (runId) => real.parentInOperation(runId),
      blockingUntracked: (runId, commit) => real.blockingUntracked(runId, commit),
    };
    assembleWithGit(port);
    return () => reached;
  }

  async function restart(): Promise<void> {
    execution.close();
    assembleWithGit();
    await execution.recover();
  }

  async function atTheMerge(reached: () => boolean, files: Record<string, string> = { 'a.txt': 'a\n' }) {
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b, [a])]);
    await work(a, files);
    await until(reached, 'the merge to get so far');
    return { run, a, b };
  }

  const setRefs = (subject: MergeSubject): { into: string; from: string } => {
    const { path: parent } = harness.db.prepare('SELECT worktree_path AS path FROM runs WHERE id = ?').get(subject.parentRunId) as { path: string };
    const into = head(parent);
    const from = head(subDir(subject.threadId));
    items().setMergeRefs(items().latestAttempt(subject.itemId)!.id, into, from);
    return { into, from };
  };

  it.each<[string, (real: BatchMerge, subject: MergeSubject) => Promise<unknown>]>([
    ['before it writes what it is to merge', async () => undefined],
    ['between writing and git', async (_real, subject) => setRefs(subject)],
    ['between git and writing the result', (real, subject) => real.merge(subject)],
  ])('merges once: %s', async (_name, upTo) => {
    const { run, a, b } = await atTheMerge(goesAway(upTo));
    await restart();

    await stateIs(run, a, 'done');
    await atWork(b);
    expect(mergeCommits(parentDir(run))).toHaveLength(1);
    expect(attemptsOf(run, a)).toHaveLength(1);
  });

  it('leaves a merge it finds in the middle, and asks', async () => {
    let left = '';
    const { run, a } = await atTheMerge(goesAway(async (_real, subject) => {
      const { from } = setRefs(subject);
      const { path: parent } = harness.db.prepare('SELECT worktree_path AS path FROM runs WHERE id = ?').get(subject.parentRunId) as { path: string };
      commit(parent, { 'shared.txt': 'parent\n' });
      expect(() => git(parent, 'merge', '--no-edit', from)).toThrow();
      left = read(parent, 'shared.txt');
    }), { 'shared.txt': 'a\n' });
    await restart();

    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toBe('merge_check: operation_in_progress: merge');
    expect(read(parentDir(run), 'shared.txt')).toBe(left);
  });

  it('merges again after a conflict it had taken back, and then has it fixed', async () => {
    const reached = goesAway(async (real, subject) => {
      const { path: parent } = harness.db.prepare('SELECT worktree_path AS path FROM runs WHERE id = ?').get(subject.parentRunId) as { path: string };
      commit(parent, { 'shared.txt': 'parent\n' });
      harness.db.prepare('UPDATE run_steps SET batch_head = ? WHERE run_id = ?').run(head(parent), subject.parentRunId);
      expect(await real.merge(subject)).toMatchObject({ type: 'conflict' });
    });
    const { run, a } = await atTheMerge(reached, { 'shared.txt': 'a\n' });
    await restart();

    await until(() => childRuns(a).length === 2, 'the fix');
    expect(attemptsOf(run, a)[1].kind).toBe('fix');
  });

  it('writes what became of the merge for a stopped batch, and starts nothing more', async () => {
    const { run, a, b } = await atTheMerge(goesAway((real, subject) => real.merge(subject)));
    harness.db.prepare('UPDATE run_steps SET stop_requested = 1 WHERE run_id = ?').run(run.runId);
    await restart();

    await until(() => itemOf(run, a).endedAt !== null, 'the batch to be stopped');
    expect(itemOf(run, a).state).toBe('done');
    expect(attemptsOf(run, a)[0].endedAt).not.toBeNull();
    expect(childRuns(b)).toEqual([]);
  });
});
