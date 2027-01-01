// The pull request of a run that has pushed: found of its own work branch, and recorded on the run.
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemotePullRequest } from '../../git/providers/types';
import { childRow, setUpBatch, tearDownBatch } from '../../../app/testing/batchHarness';
import {
  begin, execution, fixture, git, harness, newThread, setCreatePullRequest, setFindPullRequest, setGetBranchHeadSha, starter,
} from '../../../app/testing/workflowStartHarness';
import { until } from '../../sessions/testing/sessionHarness';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';

const PUSH = `
name = "push"
label = "Push"

[input]
kind = "request"
label = "request"
required = true

[[steps]]
id = "push"
skill = "review-skill"
verify = "push"
`;

const pull = (headBranch: string, fromFork: boolean | null = false): RemotePullRequest => (
  { number: 3, htmlUrl: 'https://github.com/o/r/pull/3', headBranch, fromFork } as RemotePullRequest
);

beforeEach(async () => {
  branchThere = null;
  await setUpBatch();
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'push.toml'), PUSH);
  new SqliteProjectRepository(harness.db, new SqliteWindowRepository(harness.db))
    .addRepository(1, 'https://github.com/o/r', undefined, 'github', 'o', 'r');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

/**
 * A run of the workflow whose push step has reported that it is done, in a project without an `origin`: a person lets it
 * count as done. Resolves once the run is over.
 */
async function pushed(): Promise<{ threadId: number; runId: number }> {
  const threadId = newThread();
  const { id: runId } = await begin(threadId, { workflow: 'push' });
  // As a partner does, once the run's worktree is there.
  await until(() => starter.progress(threadId, runId).branch !== null, 'the worktree');
  // The registered repository has the branch where the run's work is, unless the test says otherwise.
  const { worktreePath } = starter.progress(threadId, runId);
  setGetBranchHeadSha(async () => branchThere ?? git(worktreePath!, 'rev-parse', 'HEAD').trim());
  const rowId = childRow(threadId).id;
  await execution.runner.onEnd(rowId, { outcome: 'done', summary: 'pushed', reason: null, choice: null });
  await execution.runner.confirm({ taskId: threadId, runId }, { stepId: 'push', attempt: 1, rowIds: [rowId] }, { type: 'approve' });
  await until(() => starter.progress(threadId, runId).status === 'review', 'the run to end');
  return { threadId, runId };
}

/** What the repository says the branch is at, when it is not the run's commit. */
let branchThere: string | null = null;

const prUrl = ({ threadId, runId }: { threadId: number; runId: number }) => starter.progress(threadId, runId).prUrl;

describe('the pull request of a run that pushed', { timeout: 60_000 }, () => {
  it('is the one of the run’s own work branch, recorded on the run', async () => {
    const heads: string[] = [];
    setFindPullRequest(async (_repo, branch) => {
      heads.push(branch);
      return pull(branch);
    });
    const run = await pushed();
    await until(() => prUrl(run) !== null, 'the pull request to be recorded');
    expect(prUrl(run)).toBe('https://github.com/o/r/pull/3');
    expect(heads).toEqual([starter.progress(run.threadId, run.runId).branch]);
    // Also as a reference of the thread, without anything else having to touch it.
    expect(harness.db.prepare("SELECT target FROM thread_references WHERE thread_id = ? AND kind = 'pull_request'").all(run.threadId))
      .toEqual([{ target: expect.stringContaining('https://github.com/o/r/pull/3') }]);
  });

  it('is not recorded when its branch is not where the work of the run is', async () => {
    let looked = 0;
    setFindPullRequest(async (_repo, branch) => {
      looked += 1;
      return pull(branch);
    });
    branchThere = 'a'.repeat(40);
    const run = await pushed();
    await until(() => looked === 1, 'it to be looked up');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(prUrl(run)).toBeNull();
  });

  it('is not recorded when it is of another branch or of a fork', async () => {
    let looked = 0;
    setFindPullRequest(async (_repo, branch) => {
      looked += 1;
      return looked === 1 ? pull('task/another') : pull(branch, true);
    });
    const other = await pushed();
    const forked = await pushed();
    await until(() => looked === 2, 'both to be looked up');
    expect([prUrl(other), prUrl(forked)]).toEqual([null, null]);
  });
});

describe('a push step that the hub checks', { timeout: 60_000 }, () => {
  it('is done once the work is on `origin`, with the pull request the hub opened', async () => {
    const origin = path.join(fixture.root, 'origin.git');
    git(fixture.root, 'init', '--bare', '-b', 'main', 'origin.git');
    git(fixture.project, 'remote', 'add', 'origin', origin);
    git(fixture.project, 'push', 'origin', 'HEAD:refs/heads/main');
    const opened: string[] = [];
    // The registered repository answers with what `origin` has.
    setGetBranchHeadSha(async (_repo, branch) => git(origin, 'rev-parse', `refs/heads/${branch}`).trim());
    setCreatePullRequest(async (_repo, { head }) => {
      opened.push(head);
      return pull(head);
    });
    const threadId = newThread();
    const { id: runId } = await begin(threadId, { workflow: 'push' });
    await until(() => starter.progress(threadId, runId).branch !== null, 'the worktree');
    const { branch, worktreePath } = starter.progress(threadId, runId);
    fs.writeFileSync(path.join(worktreePath!, 'made'), 'x');
    git(worktreePath!, 'add', '-A');
    git(worktreePath!, 'commit', '-m', 'made');
    git(worktreePath!, 'push', 'origin', branch!);
    await execution.runner.onEnd(childRow(threadId).id, { outcome: 'done', summary: 'pushed', reason: null, choice: null });
    expect(starter.progress(threadId, runId)).toMatchObject({
      status: 'review',
      prUrl: 'https://github.com/o/r/pull/3',
      steps: [{ status: 'done', partners: [{ pushCheck: 'verified' }] }],
    });
    expect(opened).toEqual([branch]);
  });
});
