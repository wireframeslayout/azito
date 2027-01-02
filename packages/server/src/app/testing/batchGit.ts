// What the tests of a batch's merges do in the fixture's repository.
import fs from 'fs';
import path from 'path';
import { runPlace } from '../../modules/workflows/batch/mergePlaces';
import type { RunRef } from '../../modules/runs/Run';
import { until } from '../../modules/sessions/testing/sessionHarness';
import { childRuns, finish, started } from './batchHarness';
import { fixture, git, harness, worktreeOf } from './workflowStartHarness';

export const write = (dir: string, name: string, content: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
};

export const read = (dir: string, name: string): string => fs.readFileSync(path.join(dir, name), 'utf8');

export const commit = (dir: string, files: Record<string, string>, message = 'change'): string => {
  for (const [name, content] of Object.entries(files)) write(dir, name, content);
  git(dir, 'add', '-f', '--', ...Object.keys(files));
  git(dir, 'commit', '-q', '-m', message);
  return head(dir);
};

export const head = (dir: string): string => git(dir, 'rev-parse', 'HEAD').trim();
export const parentsOf = (dir: string, commitish = 'HEAD'): string[] => git(dir, 'rev-list', '--parents', '-n1', commitish).trim().split(' ').slice(1);
export const parentDir = (run: RunRef): string => runPlace(harness.db, run.runId).path!;
export const subDir = (threadId: number, at = 0): string => worktreeOf(childRuns(threadId)[at].id);

/** The sub-thread's run is at work, and its worktree is made. */
export async function atWork(threadId: number, count = 1): Promise<string> {
  await started(threadId, count);
  const { id } = childRuns(threadId)[count - 1];
  const made = harness.db.prepare('SELECT worktree_path AS path FROM runs WHERE id = ? AND worktree_branch IS NOT NULL');
  await until(() => made.get(id) !== undefined, `the worktree of run ${count} of thread ${threadId}`);
  return worktreeOf(id);
}

/** What the sub-thread's run does: it commits the files in its worktree, and ends. */
export async function work(threadId: number, files: Record<string, string>): Promise<string> {
  const made = commit(await atWork(threadId), files);
  await finish(threadId);
  return made;
}

/** Says to the batch that the parent's branch is where it now is, as if it had left it there. */
export const takeHeadAsKnown = (run: RunRef): void => {
  harness.db.prepare('UPDATE run_steps SET batch_head = ? WHERE run_id = ?').run(head(parentDir(run)), run.runId);
};

/** As a step that is done leaves it: untracked files it left out, or that a person approved. */
export const leftBy = (threadId: number, names: string[], files: object = { left: { total: names.length, names } }): void => {
  const { id } = childRuns(threadId).at(-1)!;
  const updated = harness.db.prepare('UPDATE run_steps SET files = ?, untracked_files = ? WHERE run_id = ?')
    .run(JSON.stringify(files), JSON.stringify(names), id);
  if (updated.changes === 0) throw new Error(`Run ${id} has no step`);
};

/** The base the parent's branch starts from, committed before a batch is started. */
export const base = (files: Record<string, string>): string => commit(fixture.project, files, 'base');
