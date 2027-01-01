// Where the PR of a workflow run goes: where the thread says, else to the branch the work starts from when `origin` has
// it, else to the repository's default branch. One rule, read into the snapshot a run keeps.
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asked, fixture, git, harness, newThread, setUp, starter, tearDown } from '../../../app/testing/workflowStartHarness';

beforeEach(async () => {
  await setUp();
  const origin = path.join(fixture.root, 'origin.git');
  git(fixture.root, 'init', '--bare', '-b', 'main', origin);
  git(fixture.project, 'remote', 'add', 'origin', origin);
  git(fixture.project, 'branch', 'release');
  git(fixture.project, 'push', 'origin', 'main', 'release');
  git(fixture.project, 'branch', 'only-here');
  git(fixture.project, 'tag', 'v1');
});
afterEach(tearDown);

const targetOf = async (more: Parameters<typeof asked>[0] = {}, threadId = newThread()): Promise<string | null> => (
  (await starter.preview(threadId, asked(more))).target.targetBranch
);

describe('the branch a workflow run opens its PR against', { timeout: 120_000 }, () => {
  it.each<[string, string | undefined, string | null]>([
    ['the default branch the work starts from', undefined, 'main'],
    ['a branch `origin` has', 'release', 'release'],
    ['a branch that is only here', 'only-here', null],
    ['a tag', 'v1', null],
    ['a commit', 'HEAD', null],
  ])('goes, for %s, to %s → %s', async (_what, baseBranch, expected) => {
    // Null: the repository's default branch.
    expect(await targetOf(baseBranch === undefined ? {} : { baseBranch })).toBe(expected);
  });

  it('goes where the thread says, whatever the work starts from', async () => {
    const threadId = newThread();
    harness.db.prepare("UPDATE tasks SET target_branch = 'only-here' WHERE id = ?").run(threadId);
    expect(await targetOf({ baseBranch: 'release' }, threadId)).toBe('only-here');
  });
});
