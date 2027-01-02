// The merge of one item with real git: what is checked before it, what it does, and what is read of one that was left.
import { execFileSync, spawn } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base, commit, head, leftBy, parentDir, parentsOf, read, subDir, takeHeadAsKnown, work, write } from '../../../app/testing/batchGit';
import {
  assembleWithGit, gitMerge, item, items, setUpBatch, startBatch, sub, tearDownBatch,
} from '../../../app/testing/batchHarness';
import { fixture, git, harness, newThread } from '../../../app/testing/workflowStartHarness';
import { CommandTimeoutError, type CommandResult } from '../../../shared/exec/commandSpec';
import { GitMerge } from '../../git/GitMerge';
import type { RunRef } from '../../runs/Run';
import { LocalTransport } from '../../servers/transport/LocalTransport';
import { until } from '../../sessions/testing/sessionHarness';
import type { BatchMerge } from './BatchMerge';
import type { MergePort, MergeSubject } from './MergePort';

beforeEach(() => setUpBatch(2));
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

interface Ready {
  subject: MergeSubject;
  run: RunRef;
  real: BatchMerge;
  parent: string;
  child: string;
  /** The parent's head and the sub-thread's commit, as they are when the merge is asked for. */
  into: string;
  from: string;
  setRefs(): void;
}

/** A sub-thread whose work has ended, with the coordinator stopped right where it asks for the merge. */
async function ready(childFiles: Record<string, string> = { 'child.txt': 'child\n' }, timeoutMs?: number): Promise<Ready> {
  let asked: MergeSubject | null = null;
  const real = gitMerge(timeoutMs);
  const port: MergePort = {
    merge: (subject) => {
      asked = subject;
      return new Promise(() => {});
    },
    inspect: (subject) => real.inspect(subject),
    parentInOperation: (runId) => real.parentInOperation(runId),
    blockingUntracked: (runId, commit) => real.blockingUntracked(runId, commit),
  };
  assembleWithGit(port);
  const thread = newThread();
  const a = sub(thread, 'a');
  const run = await startBatch(thread, [item(a)]);
  const from = await work(a, childFiles);
  await until(() => asked !== null, 'the merge to be asked for');
  const subject = asked!;
  const parent = parentDir(run);
  const into = head(parent);
  return {
    subject, run, real, parent, child: subDir(a), into, from,
    setRefs: () => items().setMergeRefs(items().latestAttempt(subject.itemId)!.id, into, from),
  };
}

const attemptOf = ({ subject }: Ready) => items().latestAttempt(subject.itemId)!;

/** Everything a refused merge has to leave as it was. */
const state = (dir: string): string => JSON.stringify([
  head(dir), git(dir, 'ls-files', '-s'), git(dir, 'status', '--porcelain=v2', '--untracked-files=all', '--ignored'),
]);

async function refused(at: Ready, reason: RegExp): Promise<void> {
  const before = state(at.parent);
  const result = await at.real.merge(at.subject);
  expect(result).toMatchObject({ type: 'check', reason: expect.stringMatching(reason) });
  expect(state(at.parent)).toBe(before);
  expect(attemptOf(at).mergeInto).toBeNull();
}

const markerOf = (dir: string): string => `azito.merge=${createHash('sha256').update(dir).digest('hex').slice(0, 24)}`;

const hook = (name: string, script: string): void => {
  fs.writeFileSync(path.join(fixture.project, '.git', 'hooks', name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
};

describe('the merge of a sub-thread', { timeout: 120_000 }, () => {
  it('writes what it is about to merge, and merges the two commits', async () => {
    const at = await ready();
    const result = await at.real.merge(at.subject);

    expect(result).toEqual({ type: 'merged', commit: head(at.parent) });
    expect(parentsOf(at.parent)).toEqual([at.into, at.from]);
    expect(attemptOf(at)).toMatchObject({ mergeInto: at.into, mergeFrom: at.from });
    expect(read(at.parent, 'child.txt').trim()).toBe('child');
  });

  it('merges nothing where the parent has it all already', async () => {
    const at = await ready();
    git(at.child, 'reset', '-q', '--hard', at.into);

    expect(await at.real.merge(at.subject)).toEqual({ type: 'merged', commit: at.into, note: 'no_changes' });
    expect(head(at.parent)).toBe(at.into);
  });

  it('runs no hook, asks for no signature or editor, and takes no setting of the merge from the repository', async () => {
    const at = await ready();
    const ran = path.join(fixture.root, 'hook-ran').replaceAll('\\', '/');
    hook('pre-merge-commit', `echo pre >> '${ran}'; exit 1`);
    hook('commit-msg', `echo msg >> '${ran}'; exit 1`);
    hook('post-merge', `echo post >> '${ran}'`);
    const branch = git(at.parent, 'symbolic-ref', '--short', 'HEAD').trim();
    for (const [key, value] of [
      ['commit.gpgsign', 'true'], ['gpg.program', 'no-such-program'], ['core.editor', 'false'], ['merge.ff', 'only'],
      ['merge.verifysignatures', 'true'], ['pull.twohead', 'ours'], ['merge.autostash', 'true'],
      [`branch.${branch}.mergeoptions`, '--squash -s ours'],
    ]) git(fixture.project, 'config', key, value);
    const config = read(fixture.project, path.join('.git', 'config'));

    expect(await at.real.merge(at.subject)).toMatchObject({ type: 'merged' });
    expect(parentsOf(at.parent)).toEqual([at.into, at.from]);
    expect(read(at.parent, 'child.txt').trim()).toBe('child');
    expect(fs.existsSync(ran)).toBe(false);
    expect(read(fixture.project, path.join('.git', 'config'))).toBe(config);
  });

  it('takes the branch, not a tag of the same name', async () => {
    const at = await ready();
    const branch = git(at.child, 'symbolic-ref', '--short', 'HEAD').trim();
    git(fixture.project, 'tag', branch, at.into);

    expect(await at.real.merge(at.subject)).toMatchObject({ type: 'merged' });
    expect(parentsOf(at.parent)).toEqual([at.into, at.from]);
  });

  it('takes a conflicting merge back and names the files', async () => {
    base({ 'shared.txt': 'base\n' });
    const at = await ready({ 'shared.txt': 'child\n' });
    commit(at.parent, { 'shared.txt': 'parent\n' });
    takeHeadAsKnown(at.run);
    write(at.parent, 'mine.txt', 'untracked\n');
    const before = state(at.parent);

    expect(await at.real.merge(at.subject)).toEqual({ type: 'conflict', files: ['shared.txt'] });
    expect(state(at.parent)).toBe(before);
    expect(fs.existsSync(path.join(git(at.parent, 'rev-parse', '--absolute-git-dir').trim(), 'MERGE_HEAD'))).toBe(false);
  });

  it('says that the merge is left unfinished where git cannot take it back', async () => {
    base({ 'shared.txt': 'base\n' });
    const at = await ready({ 'shared.txt': 'child\n' });
    commit(at.parent, { 'shared.txt': 'parent\n' });
    takeHeadAsKnown(at.run);
    vi.spyOn(GitMerge.prototype, 'abort').mockRejectedValue(new Error('git merge failed'));

    expect(await at.real.merge(at.subject)).toEqual({
      type: 'check', reason: expect.stringMatching(/^merge_left_in_progress: .*\(shared\.txt\)$/),
    });
  });
});

describe('before a merge, nothing is touched when something is not as it has to be', { timeout: 120_000 }, () => {
  const childOf = (at: Ready): number => items().latestAttempt(at.subject.itemId)!.childRunId!;
  const threadOf = (at: Ready): number => (
    (harness.db.prepare('SELECT task_id AS id FROM runs WHERE id = ?').get(childOf(at)) as { id: number }).id
  );

  it('takes in a sub-thread with only the untracked files that are accepted, and stops at any other', async () => {
    const at = await ready();
    write(at.child, 'cache/a.pyc', 'x');
    write(at.child, '日本 語.log', 'x');
    leftBy(threadOf(at), ['cache/a.pyc', '日本 語.log']);
    write(at.child, 'new.txt', 'x');
    await refused(at, /^sub_uncommitted: new\.txt$/);
    fs.rmSync(path.join(at.child, 'new.txt'));

    expect(await at.real.merge(at.subject)).toMatchObject({ type: 'merged' });
  });

  it('does not accept a tracked change under an accepted name, or what no person approved', async () => {
    const at = await ready();
    write(at.child, 'child.txt', 'changed');
    leftBy(threadOf(at), ['child.txt']);
    await refused(at, /^sub_uncommitted: child\.txt$/);
    git(at.child, 'checkout', '--', 'child.txt');

    write(at.child, 'found.log', 'x');
    leftBy(threadOf(at), ['found.log'], { changed: { total: 1, names: ['found.log'] } });
    await refused(at, /^sub_uncommitted: found\.log$/);
  });

  it('keeps an untracked file of the parent that the merge would overwrite, accepted or not', async () => {
    const at = await ready();
    write(at.parent, 'child.txt', 'mine\n');
    leftBy(threadOf(at), ['child.txt']);
    await refused(at, /^would_overwrite: child\.txt$/);
  });

  it('writes out what would break the line of a name, and counts the rest', async () => {
    const at = await ready();
    for (let i = 0; i < 12; i += 1) write(at.child, `n${String(i).padStart(2, '0')}\u202e`, 'x');
    await refused(at, /^sub_uncommitted: n00<U\+202E>, .*n09<U\+202E> \(\+2\)$/);
  });

  it.each<[string, (at: Ready) => void, RegExp]>([
    ['the sub-thread has a new file', (at) => write(at.child, 'new.txt', 'x'), /^sub_uncommitted: new\.txt$/],
    ['the sub-thread is on no branch', (at) => void git(at.child, 'checkout', '-q', '--detach'), /^sub_branch_changed/],
    ['the sub-thread is in the middle of a merge', (at) => void write(
      git(at.child, 'rev-parse', '--absolute-git-dir').trim(), 'MERGE_HEAD', `${at.into}\n`,
    ), /^sub_operation_in_progress: merge$/],
    ['a tracked file of the parent was edited', (at) => write(at.parent, 'base.txt', 'edited\n'), /^parent_uncommitted: base\.txt$/],
    ['a change is only in the parent\'s index', (at) => {
      const checkedOut = read(at.parent, 'base.txt');
      write(at.parent, 'base.txt', 'staged\n');
      git(at.parent, 'add', 'base.txt');
      write(at.parent, 'base.txt', checkedOut);
    }, /^parent_uncommitted: base\.txt$/],
    ['the parent is on another branch', (at) => void git(at.parent, 'checkout', '-q', '-b', 'elsewhere'), /^branch_changed/],
    ['the parent is in the middle of a rebase', (at) => void write(
      git(at.parent, 'rev-parse', '--absolute-git-dir').trim(), path.join('rebase-merge', 'head-name'), 'x',
    ), /^operation_in_progress: rebase$/],
    ['an ignored file would be overwritten', (at) => write(at.parent, 'child.txt', 'mine\n'), /^would_overwrite: child\.txt$/],
  ])('%s', async (_name, arrange, reason) => {
    base({ 'base.txt': 'base\n', '.gitignore': 'child.txt\n' });
    const at = await ready();
    arrange(at);
    const mine = fs.existsSync(path.join(at.parent, 'child.txt')) ? read(at.parent, 'child.txt') : null;
    await refused(at, reason);
    if (mine !== null) expect(read(at.parent, 'child.txt')).toBe(mine);
  });

  it('says where the parent is when a person committed there', async () => {
    const at = await ready();
    const moved = commit(at.parent, { 'mine.txt': 'mine\n' });
    await refused(at, /^parent_moved: /);
    expect(await at.real.merge(at.subject)).toMatchObject({ head: moved });
  });

  it('keeps a change that git was told not to look at, which git itself would lose', async () => {
    base({ 'shared.txt': 'base\n' });
    const at = await ready({ 'shared.txt': 'child\n' });
    git(at.parent, 'update-index', '--assume-unchanged', 'shared.txt');
    write(at.parent, 'shared.txt', 'mine\n');

    await refused(at, /^would_overwrite: shared\.txt$/);
    expect(read(at.parent, 'shared.txt')).toBe('mine\n');
  });

  it.each<[string, (at: Ready) => void, string]>([
    ['the sub-thread removes it', (at) => {
      git(at.child, 'rm', '-q', 'shared.txt');
      git(at.child, 'commit', '-q', '-m', 'remove');
    }, 'shared.txt'],
    ['the parent has renamed it', (at) => {
      git(at.parent, 'mv', 'shared.txt', 'renamed.txt');
      git(at.parent, 'commit', '-q', '-m', 'rename');
      takeHeadAsKnown(at.run);
    }, 'renamed.txt'],
  ])('keeps a change git was told not to look at where %s', async (_name, arrange, file) => {
    base({ 'shared.txt': 'base\n' });
    const at = await ready({ 'shared.txt': 'child\n' });
    arrange(at);
    git(at.parent, 'update-index', '--assume-unchanged', file);
    write(at.parent, file, 'mine\n');

    expect(await at.real.merge(at.subject)).toEqual({ type: 'check', reason: `would_overwrite: ${file}` });
    expect(read(at.parent, file)).toBe('mine\n');
  });

  it('is not begun beside such an edit of a file the merge does not touch: a refusal of git would drop it', async () => {
    base({ 'local.txt': 'base\n' });
    const at = await ready();
    git(at.parent, 'update-index', '--assume-unchanged', 'local.txt');
    write(at.parent, 'local.txt', 'mine\n');

    await refused(at, /^would_overwrite: local\.txt$/);
    expect(read(at.parent, 'local.txt')).toBe('mine\n');
  });

  it('finds an untracked file that differs only in case where the file system takes it for the same', async () => {
    const at = await ready({ 'note.txt': 'child\n' });
    write(at.parent, 'NOTE.TXT', 'mine\n');
    const sameFile = fs.existsSync(path.join(at.parent, 'note.txt'));

    const result = await at.real.merge(at.subject);

    expect(result.type).toBe(sameFile ? 'check' : 'merged');
    expect(read(at.parent, 'NOTE.TXT')).toBe('mine\n');
  });

  it('keeps an ignored file that lies where a folder is to be made', async () => {
    base({ '.gitignore': 'data\n' });
    const at = await ready({ 'data/new.txt': 'child\n' });
    write(at.parent, 'data', 'mine\n');

    await refused(at, /^would_overwrite: data$/);
    expect(read(at.parent, 'data')).toBe('mine\n');
  });
});

/** What happens right before the hub's own git starts, after everything has been looked at. */
function beforeGit(work: (at: GitMerge) => CommandResult | void): void {
  const real = GitMerge.prototype.merge;
  vi.spyOn(GitMerge.prototype, 'merge').mockImplementationOnce(async function merge(this: GitMerge, ...args) {
    return work(this) ?? real.apply(this, args);
  });
}

describe('what happens between the look and the merge', { timeout: 120_000 }, () => {
  it('leaves a merge a person began and is resolving, although it merges the same commit', async () => {
    base({ 'shared.txt': 'base\n' });
    const at = await ready({ 'shared.txt': 'child\n' });
    commit(at.parent, { 'shared.txt': 'parent\n' });
    takeHeadAsKnown(at.run);
    beforeGit(() => {
      expect(() => git(at.parent, 'merge', '--no-edit', at.from)).toThrow();
      write(at.parent, 'shared.txt', 'half resolved by a person\n');
    });

    expect(await at.real.merge(at.subject)).toEqual({ type: 'check', reason: 'operation_in_progress: merge' });
    expect(read(at.parent, 'shared.txt')).toBe('half resolved by a person\n');
    expect(git(at.parent, 'ls-files', '-u')).toContain('shared.txt');
  });

  it('says what a merge that was cut short left, and removes nothing', async () => {
    const at = await ready();
    beforeGit(() => {
      write(at.parent, 'child.txt', 'half\n');
      return { exitCode: 128, signal: null, stdout: '', stderr: '' };
    });

    expect(await at.real.merge(at.subject)).toEqual({ type: 'check', reason: 'merge_leftovers: child.txt' });
    // Also for a hub that was not there to see it.
    expect(await at.real.inspect(at.subject)).toEqual({ type: 'check', reason: 'merge_leftovers: child.txt' });
    expect(read(at.parent, 'child.txt')).toBe('half\n');
  });

  it('holds the item where the processes cannot be listed, and says what to do', async () => {
    const at = await ready();
    vi.spyOn(LocalTransport.prototype, 'listProcesses').mockRejectedValue(new Error('no ps'));

    const unsettled = { type: 'unsettled', reason: expect.stringMatching(/^processes_unlisted: .*Make "ps"/) };
    expect(await at.real.merge(at.subject)).toEqual(unsettled);
    expect(await at.real.inspect(at.subject)).toEqual(unsettled);
    expect(head(at.parent)).toBe(at.into);
  });
});

describe('a merge that does not end in time', { timeout: 120_000 }, () => {
  it('is stopped, and a person is asked once its git has gone', async () => {
    base({ 'shared.txt': 'base\n', '.gitattributes': '*.txt merge=slow\n' });
    const at = await ready({ 'shared.txt': 'child\n' }, 3000);
    commit(at.parent, { 'shared.txt': 'parent\n' });
    takeHeadAsKnown(at.run);
    git(fixture.project, 'config', 'merge.slow.driver', 'sleep 30');

    const result = await at.real.merge(at.subject);

    // Where git is killed outright (Windows) the reason also names the lock it left.
    expect(result).toMatchObject({ type: 'check', reason: expect.stringMatching(/^merge_timeout(:|$)/) });
    const running = execFileSync(process.platform === 'win32' ? 'tasklist' : 'ps', process.platform === 'win32' ? [] : ['-eo', 'args'], { encoding: 'utf8' });
    expect(running).not.toContain(markerOf(at.parent));
  });

  it('names the lock its git left, keeps it, and is not begun again while it is there', async () => {
    const at = await ready();
    const lock = git(at.parent, 'rev-parse', '--git-path', 'index.lock').trim();
    beforeGit(() => {
      fs.writeFileSync(lock, '');
      throw new CommandTimeoutError(1000, '', '');
    });

    expect(await at.real.merge(at.subject)).toEqual({
      type: 'check',
      reason: `merge_timeout: index_locked: ${lock} is left. You may delete it once no git works in the folder`,
    });
    expect(fs.existsSync(lock)).toBe(true);
    expect(await at.real.merge(at.subject)).toEqual({ type: 'check', reason: 'operation_in_progress: index_locked' });
    fs.rmSync(lock);
    expect(await at.real.merge(at.subject)).toMatchObject({ type: 'merged' });
  });

  it('says what else was left by it', async () => {
    const at = await ready();
    beforeGit(() => {
      write(at.parent, 'child.txt', 'half\n');
      throw new CommandTimeoutError(1000, '', '');
    });

    expect(await at.real.merge(at.subject)).toEqual({ type: 'check', reason: 'merge_timeout: merge_leftovers: child.txt' });
  });
});

describe('what is read of a merge that was left', { timeout: 120_000 }, () => {
  const merge = (at: Ready, ...args: string[]): void => void git(at.parent, 'merge', '--no-edit', ...args, at.from);

  it('has not run git where nothing was written down', async () => {
    const at = await ready();
    expect(await at.real.inspect(at.subject)).toEqual({ type: 'not_merged' });
  });

  it('is not merged where the parent is as it was', async () => {
    const at = await ready();
    at.setRefs();
    expect(await at.real.inspect(at.subject)).toEqual({ type: 'not_merged' });
  });

  it('finds the merge of the two commits, also under later commits', async () => {
    const at = await ready();
    at.setRefs();
    merge(at, '--no-ff');
    const made = head(at.parent);
    commit(at.parent, { 'later.txt': 'later\n' });

    expect(await at.real.inspect(at.subject)).toEqual({ type: 'merged', commit: made });
  });

  it('says so when a person took it in another way', async () => {
    const at = await ready();
    at.setRefs();
    merge(at, '--ff-only');

    expect(await at.real.inspect(at.subject)).toEqual({ type: 'merged', commit: at.from, note: 'by_hand' });
  });

  it.each<[string, (at: Ready) => void, RegExp]>([
    ['a merge left in the middle', (at) => merge(at, '--no-ff', '--no-commit'), /^operation_in_progress: merge$/],
    ['a change', (at) => write(at.parent, 'base.txt', 'edited\n'), /^parent_uncommitted/],
    ['a commit of someone else', (at) => void commit(at.parent, { 'mine.txt': 'mine\n' }), /^parent_moved: /],
    ['another branch', (at) => void git(at.parent, 'checkout', '-q', '-b', 'elsewhere'), /^branch_changed/],
  ])('leaves %s as it is', async (_name, arrange, reason) => {
    base({ 'base.txt': 'base\n' });
    const at = await ready();
    at.setRefs();
    arrange(at);
    const before = state(at.parent);

    expect(await at.real.inspect(at.subject)).toMatchObject({ type: 'check', reason: expect.stringMatching(reason) });
    expect(state(at.parent)).toBe(before);
  });

  it('waits for a merge that outlived the hub, and reads once it has ended', async () => {
    const at = await ready();
    at.setRefs();
    const other = spawn('git', ['-c', markerOf(at.parent), '-c', 'alias.hold=!sleep 3', 'hold'], { cwd: at.parent, stdio: 'ignore' });
    const ended = new Promise((resolve) => other.on('exit', resolve));

    // Nothing is begun beside it, and nothing is read of the folder.
    const unsettled = { type: 'unsettled', reason: expect.stringMatching(/^git_still_running: /) };
    expect(await at.real.merge(at.subject)).toEqual(unsettled);
    expect(await at.real.inspect(at.subject)).toEqual(unsettled);
    await ended;
    expect(await at.real.inspect(at.subject)).toEqual({ type: 'not_merged' });
  });
});
