// The inner door of a start, and the worktree made without a conversation: the hub's own parts over a real git repository.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { taskResourceName } from '../../../shared/resourceNames';
import { GitDiffService } from '../../git/GitDiffService';
import { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import type { IContentExtractor } from '../../llm/ContentExtractor';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { hashRunSnapshot, parseRunSnapshot } from '../snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { StepWorkspace } from '../steps/runtime/StepWorkspace';
import {
  begin, fixture, git, handedOver, harness, newThread, runCount, runs, setUp, starter, tearDown, threads, whileTrustIsAsked, worktreeOf,
} from '../../../app/testing/workflowStartHarness';
import type { PreparedRun } from './preparedProblems';

beforeEach(setUp);
afterEach(tearDown);

/** What a run of another thread was made from, as it is stored. */
async function storedSnapshot(): Promise<WorkflowRunSnapshot> {
  const threadId = newThread();
  const run = await begin(threadId);
  await starter.stop(threadId, run.id);
  const { content } = harness.db.prepare('SELECT content FROM run_snapshots WHERE run_id = ?').get(run.id) as { content: string };
  return parseRunSnapshot(content);
}

function prepared(snapshot: WorkflowRunSnapshot, branches: Partial<WorkflowRunSnapshot['target']['branches']> = {}): PreparedRun {
  const made = { ...snapshot, target: { ...snapshot.target, branches: { ...snapshot.target.branches, ...branches } } };
  return { snapshot: made, projectId: 1, fingerprint: hashRunSnapshot(made), serverName: 'local', requestId: randomUUID() };
}

const head = (cwd: string, ref = 'HEAD'): string => git(cwd, 'rev-parse', ref).trim();
const commit = (message: string): string => {
  git(fixture.project, 'commit', '--allow-empty', '-m', message);
  return head(fixture.project);
};

describe('WorkflowRunStarter.startFromSnapshot', { timeout: 120_000 }, () => {
  it('starts from the commit it is given although the base branch has moved on, once for one request ID', async () => {
    const snapshot = await storedSnapshot();
    const shown = head(fixture.project);
    commit('moved on');
    const threadId = newThread();
    const asking = prepared(snapshot, { baseCommit: shown });

    const [run, again] = await Promise.all([starter.startFromSnapshot(threadId, asking), starter.startFromSnapshot(threadId, asking)]);
    expect(again.id).toBe(run.id);
    expect(run).toMatchObject({ engine: 'steps', status: 'running', baseBranch: 'main' });
    expect(runCount(threadId)).toBe(1);
    await handedOver(run.id, 'plan');
    expect(head(worktreeOf(run.id))).toBe(shown);
    expect(harness.db.prepare('SELECT base_branch AS base FROM tasks WHERE id = ?').get(threadId)).toEqual({ base: 'main' });

    const other = { ...prepared(snapshot), requestId: asking.requestId };
    await expect(starter.startFromSnapshot(threadId, other)).rejects.toMatchObject({ code: 'id_reused' });
    await expect(starter.startFromSnapshot(threadId, prepared(snapshot))).rejects.toMatchObject({ code: 'run_active' });
    await starter.stop(threadId, run.id);
  });

  it('refuses, writing no run, what no longer holds', async () => {
    const snapshot = await storedSnapshot();
    const old = head(fixture.project);
    git(fixture.project, 'branch', 'behind', old);
    const tip = commit('moved on');
    const threadId = newThread();
    const refused = (asking: PreparedRun, code: string) => expect(starter.startFromSnapshot(threadId, asking)).rejects.toMatchObject({ code });

    await refused(prepared(snapshot, { baseCommit: 'f'.repeat(40) }), 'base_commit_missing');
    await refused(prepared(snapshot, { work: 'behind', baseCommit: tip }), 'base_commit_not_in_branch');
    await refused(prepared(snapshot, { work: 'HEAD', baseCommit: tip }), 'invalid_branch');
    await refused({ ...prepared(snapshot), fingerprint: 'a'.repeat(64) }, 'invalid_snapshot');
    await refused({ ...prepared(snapshot), serverName: 'elsewhere' }, 'invalid_snapshot');
    await refused(prepared(snapshot, { baseCommit: 'main' }), 'invalid_snapshot');
    const unknown = { ...snapshot, steps: snapshot.steps.map((s) => ({ ...s, kind: 'mystery' })) } as unknown as WorkflowRunSnapshot;
    await refused(prepared(unknown), 'unknown_step_kind');
    await refused({ ...prepared(snapshot), projectId: 2 }, 'project_mismatch');
    const copy = { workflow: snapshot.workflow, steps: snapshot.steps };
    await refused(prepared({
      ...snapshot,
      steps: [{ id: 'items', kind: 'threads', label: 'items', after: [], confirm: false, writes: true, workflow: 'flow', profiles: [] }],
      batch: {
        maxParallel: 1, skipPr: true, child: copy, fix: copy,
        items: [{ threadId: 9, title: 't', request: 'r', after: [], inputTrust: 'trusted', selfReviewMaxAttempts: null }],
      },
    }), 'batch_not_available');
    // A tag of the branch's name that holds the commit does not speak for the branch.
    git(fixture.project, 'tag', 'behind', tip);
    await refused(prepared(snapshot, { work: 'behind', baseCommit: tip }), 'base_commit_not_in_branch');

    const planned = path.join(fixture.project, '.worktrees', taskResourceName(threadId));
    fs.mkdirSync(planned, { recursive: true });
    await refused(prepared(snapshot), 'worktree_exists');
    fs.rmdirSync(planned);

    harness.db.prepare("UPDATE tasks SET input_trust = 'untrusted' WHERE id = ?").run(threadId);
    await refused(prepared(snapshot), 'input_policy_deny');
    harness.db.prepare("UPDATE tasks SET input_trust = 'trusted' WHERE id = ?").run(threadId);

    harness.db.prepare('UPDATE project_servers SET working_directory = ? WHERE project_id = 1').run(fixture.root);
    await refused(prepared(snapshot), 'project_folder_changed');
    harness.db.prepare('UPDATE project_servers SET working_directory = ? WHERE project_id = 1').run(fixture.project);

    const withProfile = { ...snapshot, profiles: { std: { ...snapshot.profiles.std, extraArgs: ['--flag'] } } };
    await refused(prepared(withProfile), 'extra_args_unsupported');
    const elsewhere = { ...snapshot, target: { ...snapshot.target, server: { ...snapshot.target.server, name: 'gone' } } };
    await refused({ ...prepared(elsewhere), serverName: 'gone' }, 'server_not_found');
    expect(runCount(threadId)).toBe(0);
  });

  it('refuses when what it was checked against changes before the run is written down', async () => {
    const snapshot = await storedSnapshot();
    const threadId = newThread();
    const changes = [
      () => harness.db.prepare("UPDATE project_servers SET working_directory = ? WHERE project_id = 1").run(fixture.root),
      () => harness.db.prepare("UPDATE project_servers SET input_policy = 'allow' WHERE project_id = 1").run(),
      () => harness.db.prepare("UPDATE tasks SET input_trust = 'untrusted' WHERE id = ?").run(threadId),
    ];
    const registered = harness.db.prepare('SELECT working_directory AS folder, input_policy AS policy FROM project_servers WHERE project_id = 1')
      .get() as { folder: string; policy: string };
    for (const change of changes) {
      // After every other check: the trust of the folder is the last thing waited for.
      let asked = 0;
      whileTrustIsAsked(() => { if ((asked += 1) === 2) change(); });
      await expect(starter.startFromSnapshot(threadId, prepared(snapshot))).rejects.toMatchObject({ code: 'settings_changed' });
      harness.db.prepare('UPDATE project_servers SET working_directory = ?, input_policy = ? WHERE project_id = 1')
        .run(registered.folder, registered.policy);
      harness.db.prepare("UPDATE tasks SET input_trust = 'trusted' WHERE id = ?").run(threadId);
    }
    expect(runCount(threadId)).toBe(0);
  });

  it('goes on only in the worktree the run before of the thread left', async () => {
    const snapshot = await storedSnapshot();
    const threadId = newThread();
    const before = await begin(threadId);
    await handedOver(before.id, 'plan');
    await starter.stop(threadId, before.id);
    const continues = { path: worktreeOf(before.id), branch: git(worktreeOf(before.id), 'branch', '--show-current').trim() };
    const going = (worktree: typeof continues): PreparedRun => {
      const target = { ...snapshot.target, continues: worktree, branches: { ...snapshot.target.branches, work: worktree.branch } };
      return prepared({ ...snapshot, target });
    };

    await expect(starter.startFromSnapshot(threadId, going({ ...continues, path: `${continues.path}-other` })))
      .rejects.toMatchObject({ code: 'worktree_changed' });
    const run = await starter.startFromSnapshot(threadId, going(continues));
    expect(worktreeOf(run.id)).toBe(continues.path);
    await starter.stop(threadId, run.id);
  });

  it('goes on with a work branch that holds the commit', async () => {
    const snapshot = await storedSnapshot();
    const old = head(fixture.project);
    const tip = commit('moved on');
    git(fixture.project, 'branch', 'ahead', tip);
    const threadId = newThread();
    const run = await starter.startFromSnapshot(threadId, prepared(snapshot, { work: 'ahead', baseCommit: old }));
    await handedOver(run.id, 'plan');
    expect(head(worktreeOf(run.id))).toBe(tip);
    await starter.stop(threadId, run.id);
  });
});

describe('StepWorkspace.ensureWorktree', { timeout: 120_000 }, () => {
  const workspace = (): StepWorkspace => new StepWorkspace({
    folders: { assertStays: () => {} },
    db: harness.db,
    taskRepo: new SqliteTaskRepository(harness.db, null as never),
    serverRepo: harness.serverRepo,
    transportFactory: harness.transportFactory,
    worktreeServiceFactory: new WorktreeServiceFactory(),
    hubGitIdentity: null,
    localHomes: { claudeConfigDir: null, codexHome: null },
    contentExtractor: { generateSlug: async () => 'slug' } as unknown as IContentExtractor,
    dataDir: fixture.dataDir,
    warn: () => undefined,
  });

  /** A run written down with its snapshot, with no step asked for and so no conversation. */
  async function unstarted(baseCommit?: string) {
    const snapshot = await storedSnapshot();
    const { fingerprint } = prepared(snapshot, { baseCommit });
    const target = { ...snapshot.target, branches: { ...snapshot.target.branches, baseCommit } };
    const threadId = threads.create({ title: 'Another', projectId: 1 }).id;
    const run = runs.startSteps(threadId, {
      serverName: 'local', baseBranch: 'main', worktree: null, request: { id: randomUUID(), hash: 'h' },
      snapshot: { content: JSON.stringify({ ...snapshot, target }), fingerprint },
    });
    return { run, target };
  }

  it('makes one worktree for calls that come at once, without a conversation', async () => {
    const { run, target } = await unstarted();
    const parts = workspace();
    const [first, second] = await Promise.all([parts.ensureWorktree(run, target), parts.ensureWorktree(run, target)]);
    expect(second).toEqual(first);
    expect(worktreeOf(run.runId)).toBe(first.path);
    expect(head(first.path)).toBe(head(fixture.project));
    expect(harness.db.prepare('SELECT COUNT(*) AS n FROM run_steps WHERE run_id = ?').get(run.runId)).toEqual({ n: 0 });
  });

  it('leaves nothing behind when the commit is not there', async () => {
    const { run, target } = await unstarted('f'.repeat(40));
    await expect(workspace().ensureWorktree(run, target)).rejects.toThrow('base_commit_missing');
    expect(harness.db.prepare('SELECT worktree_path AS path, worktree_planned_branch AS branch FROM runs WHERE id = ?').get(run.runId))
      .toEqual({ path: null, branch: null });
    expect(fs.existsSync(path.join(fixture.project, '.worktrees', taskResourceName(run.taskId)))).toBe(false);
  });
});
