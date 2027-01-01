// The coordinator of a batch: real database and git, the steps' partners told by the test.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TIMING, assemble, childRow, childRuns, finish, item, itemOf, items, itemsOf, merge, parentIs, parentRow, setUpBatch, startBatch, started,
  stateIs, states, stubborn, sub, tearDownBatch,
} from '../../../app/testing/batchHarness';
import {
  asked, execution, fixture, gate, git, harness, newThread, starter, threads, whileResourcesAreMeasured, worktreeOf,
} from '../../../app/testing/workflowStartHarness';
import { parseRunSnapshot } from '../snapshot/fingerprint';
import type { RunRef } from '../../runs/Run';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { closeProjectForDeletion } from '../../../app/projectClosing';
import { NOTHING_TO_CLEAR } from '../../../app/testing/nothingToClear';
import { until } from '../../sessions/testing/sessionHarness';
import { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import { ResourceExhaustedError } from '../../servers/resources/ResourceGuard';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { OwnedByBatchError, assertNotOwnedByBatch } from '../../runs/runEngine';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { TaskThreadRunCloser } from '../../tasks/TaskThreadRunCloser';
import { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import { runItemSource } from '../../held-answers/sources/runItemSource';
import { WaitingBatchItems } from './waitingBatchItems';
import type { HeldBranch } from './batchWorkspace';
import { atWork } from '../../../app/testing/batchGit';
import { BatchCoordinator } from './BatchCoordinator';

beforeEach(() => setUpBatch(2));
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

const source = () => runItemSource({ waiting: new WaitingBatchItems(harness.db), batch: execution.batch });

async function answer(itemId: number, action: 'retry' | 'skip' | 'skip_dependents' | 'skip_unlink' | 'stop', answerId: string = randomUUID()) {
  const { rev } = source().read(String(itemId))!;
  await source().answer(String(itemId), { rev, answer: { action }, answerId, actor: OPERATOR_PRINCIPAL });
}

const threeOf = () => {
  const parent = newThread();
  const [a, b, c] = [sub(parent, 'a'), sub(parent, 'b'), sub(parent, 'c')];
  return { parent, a, b, c };
};

const owner = (threadId: number): number | null => new SqliteRunRepository(harness.db).batchOwner(threadId);

describe('a batch of sub-threads', { timeout: 120_000 }, () => {
  it('starts two of three, the third when one has ended, and ends the step with what became of each', async () => {
    const { parent, a, b, c } = threeOf();
    const run = await startBatch(parent, [item(a), item(b), item(c)]);
    await started(a);
    await started(b);
    expect(childRuns(c)).toEqual([]);
    expect(owner(c)).toBe(parent);

    await finish(a);
    await started(c);
    await finish(b);
    await finish(c);
    await parentIs(run, 'done');

    expect(merge.merged).toEqual([a, b, c]);
    expect(parentRow(run).summary).toContain('3 merged, 0 skipped');
    expect([owner(a), owner(b), owner(c)]).toEqual([null, null, null]);
    // The sub-thread's branch starts where the parent's work branch was, and opens no PR of its own.
    const made = harness.db.prepare("SELECT content FROM run_snapshots s JOIN runs r ON r.id = s.run_id WHERE r.task_id = ?").get(a) as { content: string };
    expect(JSON.parse(made.content).target.task.skipPr).toBe(true);
  });

  it('keeps others going while one that failed waits, and takes a new attempt in the worktree it left', async () => {
    const { parent, a, b, c } = threeOf();
    const run = await startBatch(parent, [item(a), item(b), item(c)]);
    await started(a);
    await started(b);
    const [first] = childRuns(a);
    await until(() => worktreeOf(first.id) !== null, 'the worktree of the first attempt');
    await starter.stop(a, first.id);
    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toBe('child_stopped');
    await started(c);

    const detail = await source().detail(String(itemOf(run, a).id));
    expect(detail).toMatchObject({ attempt: 1, retry: { continues: true, uncommittedFiles: 0 } });
    await answer(itemOf(run, a).id, 'retry');
    await finish(b);
    await started(a, 2);
    expect(worktreeOf(childRuns(a)[1].id)).toBe(worktreeOf(first.id));
  });

  it('takes a new attempt where the worktree was removed by hand, and says which branch is in the way', async () => {
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b)]);
    await started(a);
    await started(b);
    const [first] = childRuns(a);
    await until(() => worktreeOf(first.id) !== null, 'the worktree of the first attempt');
    await starter.stop(a, first.id);
    await stateIs(run, a, 'confirm');
    fs.rmSync(worktreeOf(first.id), { recursive: true, force: true });
    expect(await source().detail(String(itemOf(run, a).id))).toMatchObject({ retry: { continues: false, heldBranch: null } });

    await answer(itemOf(run, a).id, 'retry');
    await started(a, 2);

    // A commit left on the branch of an attempt is not given up with its folder.
    const [, second] = childRuns(a);
    const folder = await atWork(a, 2);
    fs.writeFileSync(path.join(folder, 'work.txt'), 'work\n');
    git(folder, 'add', '-A');
    git(folder, 'commit', '-qm', 'work');
    await starter.stop(a, second.id);
    await stateIs(run, a, 'confirm');
    fs.rmSync(folder, { recursive: true, force: true });
    const heldOf = async () => (await source().detail(String(itemOf(run, a).id)) as { retry: { heldBranch: HeldBranch | null } }).retry.heldBranch;
    const shown = (await heldOf())!;
    expect(shown).toEqual({ branch: expect.stringMatching(/^task\//), repository: fixture.project, renameTo: `saved-${shown.branch.slice('task/'.length)}` });
    // A name somebody has taken meanwhile is not the one shown.
    // A branch called as a folder does not stand in the way either.
    git(fixture.project, 'branch', 'saved', 'main');
    git(fixture.project, 'branch', shown.renameTo!, 'main');
    const held = (await heldOf())!;
    expect(held.renameTo).toBe(`${shown.renameTo}-2`);

    // The command as the screen shows it, then the choice it was shown for.
    git(held.repository, 'branch', '-m', held.branch, held.renameTo!);
    expect(await heldOf()).toBeNull();
    await answer(itemOf(run, a).id, 'retry');
    await started(a, 3);
  });

  it('asks about what failed, and skipping says what becomes of what waits for it', async () => {
    const { parent, a, b, c } = threeOf();
    const run = await startBatch(parent, [item(a), item(b, [a]), item(c, [b])]);
    await started(a);
    await starter.stop(a, childRuns(a)[0].id);
    await stateIs(run, a, 'confirm');

    const shown = source().read(String(itemOf(run, a).id))!;
    expect(shown.choices.map((choice) => choice.id)).toEqual(['retry', 'skip_dependents', 'skip_unlink', 'stop']);
    expect(await source().detail(shown.itemId)).toMatchObject({ dependents: [{ threadId: b, title: 'b' }, { threadId: c, title: 'c' }] });
    await expect(source().answer(shown.itemId, { rev: 'old', answer: { action: 'skip_unlink' }, answerId: randomUUID(), actor: OPERATOR_PRINCIPAL }))
      .rejects.toMatchObject({ code: 'changed' });

    await answer(Number(shown.itemId), 'skip_dependents');
    await parentIs(run, 'done');
    expect(states(run)).toEqual(['skipped', 'skipped', 'skipped']);
    expect(parentRow(run).summary).toContain('0 merged');
  });

  it('starts what waited for a skipped one when the dependency is dropped, and takes one answer only', async () => {
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b, [a])]);
    await started(a);
    await starter.stop(a, childRuns(a)[0].id);
    await stateIs(run, a, 'confirm');
    const id = itemOf(run, a).id;
    const { rev } = source().read(String(id))!;
    const give = (answerId: string) => source().answer(String(id), { rev, answer: { action: 'skip_unlink' }, answerId, actor: OPERATOR_PRINCIPAL });

    const answerId = randomUUID();
    await give(answerId);
    await give(answerId);
    await expect(give(randomUUID())).rejects.toMatchObject({ code: 'changed' });
    await started(b);
  });

  it('puts a merge that cannot be made to a person', async () => {
    const { parent, a } = threeOf();
    merge.results = [{ type: 'check', reason: 'parent_uncommitted: a.txt' }];
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await finish(a);
    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toBe('merge_check: parent_uncommitted: a.txt');
    // No run has resolved a conflict yet: merging again may start one.
    expect(await source().detail(String(itemOf(run, a).id))).toMatchObject({ fixUsed: false });
    expect(parentRow(run).state).toBe('running');
  });

  it('waits while the server has no room, and tries again', async () => {
    const { parent, a } = threeOf();
    vi.spyOn(starter, 'startFromSnapshot').mockRejectedValueOnce(new ResourceExhaustedError('local', {} as never));
    const run = await startBatch(parent, [item(a)]);
    await until(() => itemOf(run, a).reason === 'insufficient_resources', 'the reason');
    expect(itemOf(run, a).state).toBe('waiting');
    await started(a);
  });

  it('puts a start that is refused three times to a person', async () => {
    const { parent, a } = threeOf();
    vi.spyOn(starter, 'startFromSnapshot').mockRejectedValue(new Error('no'));
    const run = await startBatch(parent, [item(a)]);
    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toBe('start_refused: no');
    expect(starter.startFromSnapshot).toHaveBeenCalledTimes(3);
  });

  it('holds its sub-threads against other runs until it has ended', async () => {
    const { parent, a } = threeOf();
    await startBatch(parent, [item(a)]);
    await started(a);
    expect((await starter.preview(a, asked())).problems.map((found) => found.code)).toContain('owned_by_batch');
    await expect(starter.start(a, { ...asked(), fingerprint: '0'.repeat(64), requestId: randomUUID() }))
      .rejects.toBeInstanceOf(OwnedByBatchError);
    expect(() => assertNotOwnedByBatch(a, owner(a))).toThrow(OwnedByBatchError);
  });

  it('is not joined by a second batch of the same sub-thread', async () => {
    const { parent, a } = threeOf();
    await startBatch(parent, [item(a)]);
    await started(a);
    const other = newThread();
    harness.db.prepare('UPDATE tasks SET parent_id = ? WHERE id = ?').run(other, a);
    const second = await startBatch(other, [item(a)]);
    await parentIs(second, 'confirm');
    expect(parentRow(second).reason).toContain('owned_by_batch');
    expect(itemsOf(second)).toEqual([]);
  });

  it('stops every sub-thread before it says it has stopped, and starts no other', async () => {
    const { parent, a, b, c } = threeOf();
    const run = await startBatch(parent, [item(a), item(b), item(c)]);
    await started(a);
    await started(b);

    expect(await execution.runner.stop(run)).toEqual([]);
    expect([childRuns(a)[0].status, childRuns(b)[0].status, childRuns(c).length]).toEqual(['failed', 'failed', 0]);
    expect([owner(a), owner(c)]).toEqual([null, null]);
  });

  it('names the sub-thread that has not stopped, and asks only that one again', async () => {
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b)]);
    await started(a);
    await started(b);
    stubborn.add(childRow(a).id);

    const left = await execution.runner.stop(run);
    expect(left).toEqual([`step "items": sub-threads not seen to have stopped: #${a}`]);
    expect(parentRow(run).pending).toBe(1);
    expect(owner(a)).toBe(parent);

    stubborn.clear();
    expect(await execution.runner.stop(run)).toEqual([]);
    expect(owner(a)).toBeNull();
  });

  it('starts nothing, or stops what it started, when it is stopped while a run is being made', async () => {
    const { parent, a, b } = threeOf();
    let stopping: Promise<string[]> | undefined;
    let run: Awaited<ReturnType<typeof startBatch>> | undefined;
    whileResourcesAreMeasured(() => { stopping ??= execution.runner.stop(run!); });
    run = await startBatch(parent, [item(a), item(b)]);
    await until(() => stopping !== undefined, 'the stop');

    expect(await stopping).toEqual([]);
    expect(childRuns(a)).toEqual([]);
    expect(childRuns(b)).toEqual([]);
    expect([owner(a), owner(b)]).toEqual([null, null]);
  });

  it('lets the merge under way end before it stops', async () => {
    const { parent, a } = threeOf();
    let release!: () => void;
    merge.during = () => new Promise<void>((resolve) => { release = resolve; });
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await finish(a);
    await until(() => merge.merged.length === 1, 'the merge to be asked');

    const stopping = execution.runner.stop(run);
    release();
    expect(await stopping).toEqual([]);
    expect(itemOf(run, a).state).toBe('done');
  });

  it('stops the whole batch on that answer', async () => {
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b)]);
    await started(a);
    await started(b);
    await finish(a, 'failed');
    await starter.stop(a, childRuns(a)[0].id);
    await stateIs(run, a, 'confirm');

    await answer(itemOf(run, a).id, 'stop');
    expect(childRuns(b)[0].status).toBe('failed');
    expect(owner(b)).toBeNull();
  });

  it('is stopped before its thread is archived, without either waiting for the other', async () => {
    const { parent, a, b } = threeOf();
    await startBatch(parent, [item(a), item(b)]);
    await started(a);
    const runs = new SqliteRunRepository(harness.db);
    const archive = new ThreadArchiveService(threads, {
      holdsBatch: (id) => runs.holdsBatch(id),
      // The hub's own judgement of who may be closed.
      assertCloseable: (id, stoppingBatch) => new TaskThreadRunCloser({
        taskRepo: new SqliteTaskRepository(harness.db, null as never), taskCleanupService: { assertWindowCloseable: () => {} },
      } as never).assertCloseable(id, stoppingBatch),
      stopSteps: (id) => execution.runner.stopTask(id),
      close: async () => {},
      reopen: () => {},
    }, { assertIdle: () => {}, close: async () => {}, reopened: () => {} }, gate);

    await expect(archive.archive(a, OPERATOR_PRINCIPAL, { endConversations: true })).rejects.toBeInstanceOf(OwnedByBatchError);
    await archive.archive(parent, OPERATOR_PRINCIPAL, { endConversations: true });

    expect([threads.find(parent)!.archivedAt, threads.find(a)!.archivedAt, threads.find(b)!.archivedAt]).not.toContain(null);
    expect(childRuns(a)[0].status).toBe('failed');
  });

  it('is not stopped for an archive that a sub-thread\'s window would refuse', async () => {
    const { parent, a, b } = threeOf();
    await startBatch(parent, [item(a), item(b)]);
    await started(a);
    const runs = new SqliteRunRepository(harness.db);
    const stopSteps = vi.fn(async () => []);
    const archive = new ThreadArchiveService(threads, {
      holdsBatch: (id) => runs.holdsBatch(id),
      assertCloseable: (id) => { if (id === b) throw new Error('window cannot be closed'); },
      stopSteps,
      close: async () => {},
      reopen: () => {},
    }, { assertIdle: () => {}, close: async () => {}, reopened: () => {} }, gate);

    await expect(archive.archive(parent, OPERATOR_PRINCIPAL, { endConversations: true })).rejects.toThrow('window cannot be closed');
    expect(stopSteps).not.toHaveBeenCalled();
    expect(owner(a)).toBe(parent);
  });

  it('is archived once a sub-thread\'s conversation that kept its run from stopping is put away', async () => {
    const { parent, a } = threeOf();
    await startBatch(parent, [item(a)]);
    await started(a);
    const row = childRow(a).id;
    stubborn.add(row);
    const runs = new SqliteRunRepository(harness.db);
    const archive = new ThreadArchiveService(threads, {
      holdsBatch: (id) => runs.holdsBatch(id),
      assertCloseable: () => {},
      stopSteps: (id) => execution.runner.stopTask(id),
      close: async () => {},
      reopen: () => {},
    }, { assertIdle: () => {}, close: async (id) => { if (id === a) stubborn.delete(row); }, reopened: () => {} }, gate);

    await archive.archive(parent, OPERATOR_PRINCIPAL, { endConversations: true });

    expect([threads.find(parent)!.archivedAt, threads.find(a)!.archivedAt]).not.toContain(null);
    expect(owner(a)).toBeNull();
  });

  it('asks again for a fix that was refused as the fix it was, while the others go on', async () => {
    const { parent, a, b } = threeOf();
    merge.results = [{ type: 'conflict', files: ['a.txt'] }];
    const run = await startBatch(parent, [item(a), item(b)]);
    await started(a);
    await started(b);
    vi.spyOn(starter, 'startFromSnapshot').mockRejectedValueOnce(new ResourceExhaustedError('local', {} as never));
    await finish(a);

    await started(a, 2);
    expect(items().attempts(itemOf(run, a).id).map((each) => each.kind)).toEqual(['work', 'fix']);
  });

  it('asks a person at the second conflict of an item', async () => {
    const { parent, a } = threeOf();
    merge.results = [{ type: 'conflict', files: [] }, { type: 'conflict', files: [] }];
    // A fix of one step, which one report ends.
    const workflows = path.join(fixture.root, 'workflows');
    const look = fs.readFileSync(path.join(workflows, 'look.toml'), 'utf8');
    fs.writeFileSync(path.join(workflows, 'merge-fix.toml'), look.replace('name = "look"', 'name = "merge-fix"\nstandalone = false'));
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await finish(a);
    await started(a, 2);
    await finish(a);

    await stateIs(run, a, 'confirm');
    expect(itemOf(run, a).reason).toBe('merge_conflict');
    expect(await source().detail(String(itemOf(run, a).id))).toMatchObject({ fixUsed: true });
  });

  it('makes no timer once it is closed', () => {
    const coordinator = new BatchCoordinator({ db: harness.db, gate, timing: TIMING } as never);
    const timers = vi.spyOn(global, 'setInterval');
    coordinator.close();

    coordinator.resume(1);

    expect(timers).not.toHaveBeenCalled();
  });

  it('says of an item that a folder is in the way of a new attempt', async () => {
    const { parent, a } = threeOf();
    const transport = harness.transportFactory.getTransport(harness.serverRepo.findByName('local')!);
    const taken = await new WorktreeServiceFactory().create(transport).plannedPath(fixture.project, a);
    fs.mkdirSync(taken, { recursive: true });
    const run = await startBatch(parent, [item(a)]);
    await stateIs(run, a, 'confirm');

    expect(await source().detail(String(itemOf(run, a).id))).toMatchObject({ retry: { continues: false, takenPath: taken } });
  });

  it('ends the step later when its end could not be written', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    const real = execution.runner.onEnd.bind(execution.runner);
    let failed = false;
    vi.spyOn(execution.runner, 'onEnd').mockImplementation(async (rowId, end) => {
      if (rowId === parentRow(run).id && !failed) {
        failed = true;
        throw new Error('the database is busy');
      }
      return real(rowId, end);
    });
    await finish(a);

    await parentIs(run, 'done');
    expect(failed).toBe(true);
  });

  it('starts nothing in the family while the thread is being archived or deleted', async () => {
    const { parent, a } = threeOf();
    let during: unknown;
    await gate.withBatchStopped(parent, {
      holdsBatch: () => true,
      check: () => {},
      stop: async () => {
        during = await gate.withActive(a, () => 'started').catch((err: unknown) => err);
        return [];
      },
      work: async () => {},
    });
    expect(during).toMatchObject({ code: 'thread_closing' });
    expect(await gate.withActive(a, () => 'started')).toBe('started');
  });

  it('is found when it began while the lock was waited for, and stopped before the work', async () => {
    const parent = newThread();
    const done: string[] = [];
    let looked = 0;

    await gate.withBatchStopped(parent, {
      holdsBatch: () => ++looked > 1,
      check: () => { done.push('check'); },
      stop: async () => { done.push('stop'); return []; },
      work: async () => { done.push('work'); },
    });

    expect(done).toEqual(['check', 'stop', 'work']);
  });

  it('refuses a run from a snapshot, an automation\'s door, on a sub-thread it holds', async () => {
    const { parent, a } = threeOf();
    await startBatch(parent, [item(a)]);
    await started(a);
    const { content, fingerprint } = harness.db.prepare(
      'SELECT s.content, s.fingerprint FROM run_snapshots s JOIN runs r ON r.id = s.run_id WHERE r.task_id = ?',
    ).get(a) as { content: string; fingerprint: string };

    await expect(starter.startFromSnapshot(a, {
      snapshot: parseRunSnapshot(content), fingerprint, serverName: 'local', projectId: 1, requestId: randomUUID(),
    })).rejects.toMatchObject({ code: 'owned_by_batch' });
    expect(childRuns(a)).toHaveLength(1);
  });

  it('is stopped when its project is being deleted', async () => {
    const { parent, a, b } = threeOf();
    await startBatch(parent, [item(a), item(b)]);
    await started(a);
    const closing = closeProjectForDeletion({
      gate, runner: execution.runner, threads, ...NOTHING_TO_CLEAR,
      tasks: { stepsHold: (id) => new SqliteRunRepository(harness.db).stepsHold(id) },
      executions: { stopByTaskId: () => false, stopSettled: async () => null },
    });

    expect(await closing(1, { evenIfUnreachable: false })).toMatchObject({ refused: null });
    expect(childRuns(a)[0].status).toBe('failed');
  });
});

describe('a batch after a restart of the hub', { timeout: 120_000 }, () => {
  const restart = async (whileDown: () => Promise<void> | void = () => {}): Promise<void> => {
    execution.close();
    await whileDown();
    assemble();
    await execution.recover();
  };

  it('goes on with the sub-threads at work, and hears their end', async () => {
    const { parent, a, b } = threeOf();
    const run = await startBatch(parent, [item(a), item(b)]);
    await started(a);
    await started(b);
    await restart();

    await finish(a);
    await finish(b);
    await parentIs(run, 'done');
    expect([childRuns(a).length, childRuns(b).length]).toEqual([1, 1]);
  });

  it('asks again under the same ID for a run that was written down and not made', async () => {
    const { parent, a } = threeOf();
    const asking = vi.spyOn(starter, 'startFromSnapshot').mockImplementationOnce(() => {
      execution.close();
      return Promise.reject(new Error('the hub goes away'));
    });
    const run = await startBatch(parent, [item(a)]);
    await until(() => asking.mock.calls.length === 1, 'the start');
    const written = harness.db.prepare('SELECT start_request_id AS id, child_run_id AS child FROM run_item_attempts').all();
    expect(written).toEqual([{ id: expect.any(String), child: null }]);
    await restart();

    await started(a);
    await stateIs(run, a, 'running');
    const made = harness.db.prepare('SELECT start_request_id AS id FROM runs WHERE task_id = ?').get(a);
    expect(made).toEqual({ id: (written[0] as { id: string }).id });
  });

  it('asks the merge port what became of a merge it was stopped in', async () => {
    const { parent, a } = threeOf();
    merge.during = () => new Promise<void>(() => {});
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await finish(a);
    await stateIs(run, a, 'merging');
    merge.during = async () => undefined;
    await restart();

    await parentIs(run, 'done');
    expect(merge.inspected).toEqual([a]);
    expect(merge.merged).toEqual([a]);
  });

  it('goes on from the end of a sub-thread that ended while it was down', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await restart(() => {
      harness.db.prepare("UPDATE run_steps SET state = 'done' WHERE id = ?").run(childRow(a).id);
      harness.db.prepare("UPDATE runs SET status = 'review' WHERE task_id = ?").run(a);
    });

    await parentIs(run, 'done');
    expect(merge.merged).toEqual([a]);
  });

  it('takes the run it made and had not written down, and makes no second', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await restart(() => { harness.db.prepare('UPDATE run_item_attempts SET child_run_id = NULL').run(); });

    await until(() => harness.db.prepare('SELECT child_run_id AS child FROM run_item_attempts').all()
      .every((row) => (row as { child: number | null }).child !== null), 'the run to be written down');
    await finish(a);
    await parentIs(run, 'done');
    expect(childRuns(a)).toHaveLength(1);
  });

  it('withdraws what was only written down when the batch is stopped, and starts nothing', async () => {
    const { parent, a } = threeOf();
    const asking = vi.spyOn(starter, 'startFromSnapshot').mockImplementationOnce(() => {
      execution.close();
      return Promise.reject(new Error('the hub goes away'));
    });
    const run = await startBatch(parent, [item(a)]);
    await until(() => asking.mock.calls.length === 1, 'the start');
    execution.close();
    assemble();

    expect(await execution.runner.stop(run)).toEqual([]);
    await execution.recover();
    expect(childRuns(a)).toEqual([]);
    expect(owner(a)).toBeNull();
  });

  it('stops the sub-threads of a batch that was being stopped, and starts no other', async () => {
    const { parent, a, b, c } = threeOf();
    const run = await startBatch(parent, [item(a), item(b), item(c)]);
    await started(a);
    await started(b);
    stubborn.add(childRow(a).id);
    await execution.runner.stop(run);
    stubborn.clear();
    await restart();

    await until(() => owner(a) === null, 'the sub-threads to be let go of');
    expect(childRuns(c)).toEqual([]);
  });
});

describe('a batch that a person confirms', { timeout: 120_000 }, () => {
  it('is not sent back once it has merged', async () => {
    vi.restoreAllMocks();
    await tearDownBatch();
    await setUpBatch(1, true);
    const parent = newThread();
    const a = sub(parent, 'a');
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await finish(a);
    await parentIs(run, 'confirm');

    const target = { stepId: 'items', attempt: 1, rowIds: [parentRow(run).id] };
    await expect(execution.runner.confirm(run, target, { type: 'reject', comment: 'again' }))
      .rejects.toMatchObject({ code: 'batch_cannot_redo' });
    await execution.runner.confirm(run, target, { type: 'approve' });
    expect(parentRow(run).state).toBe('done');
  });
});

/** A sub-thread whose partner goes on when its run is stopped: the run is `failed` and not seen to have stopped. */
async function withStubbornFailure(run: RunRef, threadId: number): Promise<void> {
  stubborn.add(childRow(threadId).id);
  await expect(starter.stop(threadId, childRuns(threadId)[0].id)).rejects.toMatchObject({ code: 'steps_still_running' });
  await stateIs(run, threadId, 'confirm');
}

const settleDown = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, TIMING.retryMs * 4));

describe('a sub-thread that has not been seen to stop', { timeout: 120_000 }, () => {
  it('is skipped, and kept until it has stopped', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await withStubbornFailure(run, a);
    await answer(itemOf(run, a).id, 'skip');
    await settleDown();

    expect(parentRow(run)).toMatchObject({ state: 'running', reason: `waiting_to_stop: #${a}` });
    expect(owner(a)).toBe(parent);

    stubborn.clear();
    await parentIs(run, 'done');
    expect(owner(a)).toBeNull();
    // Its only sub-thread was skipped: nothing is left waiting to stop, and the row says nothing was taken in.
    expect(parentRow(run).reason).toBe('nothing_merged');
  });

  it('is asked again only once it has stopped', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    await withStubbornFailure(run, a);
    await answer(itemOf(run, a).id, 'retry');
    await settleDown();

    expect(childRuns(a)).toHaveLength(1);
    expect(itemOf(run, a).state).toBe('waiting');
    expect(parentRow(run).reason).toBe(`waiting_to_stop: #${a}`);

    stubborn.clear();
    await started(a, 2);
    await until(() => parentRow(run).reason === null, 'the reason to go');
  });

  it('is no longer said not to have stopped once it has, without another press', async () => {
    const { parent, a } = threeOf();
    const run = await startBatch(parent, [item(a)]);
    await started(a);
    stubborn.add(childRow(a).id);
    expect(await execution.runner.stop(run)).toHaveLength(1);
    expect(parentRow(run).pending).toBe(1);

    stubborn.clear();
    await until(() => parentRow(run).pending === 0, () => `the mark to be taken off: ${JSON.stringify(parentRow(run))}`);
    expect(parentRow(run).reason).toBe('stopped_by_user');
    expect(owner(a)).toBeNull();
  });
});

describe('the answer to stop the whole batch', { timeout: 120_000 }, () => {
  it('is carried out after a hub that goes away right after writing it, and nothing more is started', async () => {
    const { parent, a, b, c } = threeOf();
    const d = sub(parent, 'd');
    const run = await startBatch(parent, [item(a), item(b), item(c), item(d)]);
    await started(a);
    await started(b);
    await starter.stop(a, childRuns(a)[0].id);
    await stateIs(run, a, 'confirm');
    await started(c);
    vi.spyOn(execution.runner, 'stop').mockImplementationOnce(() => {
      execution.close();
      return Promise.reject(new Error('the hub goes away'));
    });

    await expect(answer(itemOf(run, a).id, 'stop')).rejects.toThrow('the hub goes away');
    assemble();
    await execution.recover();

    await until(() => owner(d) === null, 'the batch to be stopped');
    expect([childRuns(b)[0].status, childRuns(c)[0].status]).toEqual(['failed', 'failed']);
    expect(childRuns(d)).toEqual([]);
    expect(parentRow(run).state).toBe('cancelled');
  });
});
