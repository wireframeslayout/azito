// The pull request of a run that has pushed: found of its own work branch, and recorded on the run.
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemotePullRequest } from '../../git/providers/types';
import { childRow, setUpBatch, tearDownBatch } from '../../../app/testing/batchHarness';
import { begin, execution, fixture, harness, newThread, setFindPullRequest, starter } from '../../../app/testing/workflowStartHarness';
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
  await setUpBatch();
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'push.toml'), PUSH);
  new SqliteProjectRepository(harness.db, new SqliteWindowRepository(harness.db))
    .addRepository(1, 'https://github.com/o/r', undefined, 'github', 'o', 'r');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await tearDownBatch();
});

/** A run of the workflow whose push step has reported that it is done; resolves once the run is over. */
async function pushed(): Promise<{ threadId: number; runId: number }> {
  const threadId = newThread();
  const { id: runId } = await begin(threadId, { workflow: 'push' });
  // As a partner does, once the run's worktree is there.
  await until(() => starter.progress(threadId, runId).branch !== null, 'the worktree');
  await execution.runner.onEnd(childRow(threadId).id, { outcome: 'done', summary: 'pushed', reason: null, choice: null });
  await until(() => starter.progress(threadId, runId).status === 'review', 'the run to end');
  return { threadId, runId };
}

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
