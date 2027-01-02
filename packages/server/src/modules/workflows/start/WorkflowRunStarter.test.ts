// Starting and stopping a workflow run of a thread, with the hub's own parts, real git, real runner processes and a fake
// `claude`.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { KeyedMutex } from '../../../shared/keyedMutex';
import type { RunRef } from '../../runs/Run';
import { until } from '../../sessions/testing/sessionHarness';
import { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import { ExecuteTaskUseCase } from '../../tasks/execution/ExecuteTaskUseCase';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { TaskThreadRunCloser } from '../../tasks/TaskThreadRunCloser';
import { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import { ThreadGate } from '../../threads/ThreadGate';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { recoverRuns } from '../steps/recovery/recoverRuns';
import { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import {
  announced, asked, attach, begin, codes, execution, executing, failAnnouncing, fixture, flag, git, handedOver, harness, newThread, profiles, release, report, rowOf,
  rows, runCount, runs, setUp, starter, statusOf, tearDown, threads, WORKFLOW, worktreeOf, writeSkill, removeWorktree, whileTrustIsAsked,
} from '../../../app/testing/workflowStartHarness';
import workflowRunRoutes from './workflowRunRoutes';

const SECRET_ARG = '--do-not-show';

beforeEach(setUp);
afterEach(tearDown);

describe('WorkflowRunStarter', { timeout: 120_000 }, () => {
  it('shows what would run, then starts it once and carries it to its end', async () => {
    const threadId = newThread();
    const preview = await starter.preview(threadId, asked());
    expect(preview.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(preview.steps.map((s) => [s.id, s.after, s.skill, s.writes, s.confirm])).toEqual([
      ['plan', [], 'plan-skill', false, true], ['implement', ['plan'], 'impl-skill', true, false], ['review', ['implement'], 'review-skill', false, false],
    ]);
    expect(preview.target).toMatchObject({ serverName: 'local', workingDirectory: fixture.project, baseBranch: 'main', continues: null });
    expect(preview.externalText).toBeNull();

    const requestId = randomUUID();
    const body = { ...asked(), fingerprint: preview.fingerprint!, requestId };
    const [run, again] = await Promise.all([starter.start(threadId, body), starter.start(threadId, body)]);
    expect(again.id).toBe(run.id);
    expect(run).toMatchObject({ engine: 'steps', status: 'running', serverName: 'local', baseBranch: 'main' });
    expect(runCount(threadId)).toBe(1);
    expect(harness.db.prepare('SELECT approved_snapshot_id IS NOT NULL AS approved FROM runs WHERE id = ?').get(run.id)).toEqual({ approved: 1 });
    expect(announced).toContainEqual([threadId, 'running']);
    await expect(starter.start(threadId, { ...body, request: 'Something else' })).rejects.toMatchObject({ code: 'id_reused' });
    await expect(starter.start(threadId, { ...body, requestId: randomUUID() })).rejects.toMatchObject({ code: 'run_active', status: 409 });

    const plan = await handedOver(run.id, 'plan');
    report(plan);
    release('plan');
    await until(() => rowOf(run.id, 'plan')!.state === 'confirm', 'the plan to wait');
    await execution.runner.confirm({ taskId: threadId, runId: run.id }, { stepId: 'plan', attempt: 1, rowIds: [plan.id] }, { type: 'approve' });
    report(await handedOver(run.id, 'implement'));
    release('implement');
    report(await handedOver(run.id, 'review'));
    release('review');
    await until(() => statusOf(run.id) === 'review', 'the run to end');
    expect(announced).toContainEqual([threadId, 'review']);
    await starter.stop(threadId, run.id);
    expect(statusOf(run.id)).toBe('review');
  });

  it('keeps the task PR setting separate from the value requested for this preview', async () => {
    const threadId = newThread();
    const preview = await starter.preview(threadId, asked({ skipPr: true }));
    expect(preview.target).toMatchObject({ taskSkipPr: false, skipPr: true });
  });

  it('refuses a start when what was shown has changed', async () => {
    const threadId = newThread();
    const changes: Array<() => void> = [
      () => writeSkill('plan-skill', `hold:${flag('plan')} changed`),
      () => fs.writeFileSync(path.join(fixture.root, 'workflows', 'flow.toml'), WORKFLOW.replace('label = "Flow"', 'label = "Other"')),
      () => { harness.db.prepare("UPDATE execution_profiles SET effort = 'high' WHERE name = 'std'").run(); },
      () => { harness.db.prepare("UPDATE project_servers SET branch = 'main' WHERE project_id = 1").run(); },
      () => { threads.rename(threadId, 'Another title'); },
    ];
    for (const change of changes) {
      const { fingerprint } = await starter.preview(threadId, asked());
      change();
      // The loader reads by modification time, which may not have moved on.
      new SidekickPackageLoader().invalidateCache();
      await expect(starter.start(threadId, { ...asked(), fingerprint: fingerprint!, requestId: randomUUID() }))
        .rejects.toMatchObject({ status: 409, code: 'workflow_changed', preview: { fingerprint: expect.any(String) } });
    }
    const { fingerprint } = await starter.preview(threadId, asked());
    await expect(starter.start(threadId, { ...asked({ request: 'Another request' }), fingerprint: fingerprint!, requestId: randomUUID() }))
      .rejects.toMatchObject({ code: 'workflow_changed' });
    expect(runCount(threadId)).toBe(0);
  });

  it('says why it cannot be started, step by step, without the extra arguments of a profile', async () => {
    const threadId = newThread();
    profiles.create({ name: 'args', label: 'a', harness: 'claude', model: null, effort: null, permissionMode: 'default', extraArgs: [SECRET_ARG] });
    profiles.create({ name: 'codex', label: 'c', harness: 'codex', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
    const withArgs = await starter.preview(threadId, asked({ defaultProfile: 'args' }));
    expect(withArgs.fingerprint).toBeNull();
    expect(withArgs.problems.map((p) => [p.stepId, p.code])).toEqual([
      ['plan', 'extra_args_unsupported'], ['implement', 'extra_args_unsupported'], ['review', 'extra_args_unsupported'],
    ]);
    expect(withArgs.steps).toHaveLength(3);
    expect(JSON.stringify(withArgs)).not.toContain(SECRET_ARG);
    expect(codes(await starter.preview(threadId, asked({ defaultProfile: 'codex' })))).toContain('harness_unsupported');
    expect(codes(await starter.preview(threadId, asked({ defaultProfile: 'none' })))).toContain('profile_not_found');
    expect(codes(await starter.preview(threadId, asked({ workflow: 'none' })))).toEqual(['workflow_not_found']);
    expect(codes(await starter.preview(threadId, asked({ serverName: 'nowhere' })))).toContain('server_not_found');
    expect(codes(await starter.preview(threadId, asked({ workingDirectory: fixture.root })))).toContain('outside_project');
    for (const baseBranch of ['-x', 'refs/heads/main', 'origin/main']) {
      expect(codes(await starter.preview(threadId, asked({ baseBranch })))).toContain('invalid_branch');
    }
    expect(codes(await starter.preview(threadId, asked({ baseBranch: 'no-such-branch' })))).toEqual(['no_base_branch']);
    expect(codes(await starter.preview(threadId, asked({ workingDirectory: 'relative' })))).toContain('outside_project');
    writeSkill('plan-skill', '{{task.nothing}}');
    expect(codes(await starter.preview(threadId, asked()))).toContain('unknown_variables');
  });

  it('shows the text someone outside wrote, holds it in the fingerprint, and refuses it where the server takes none', async () => {
    const threadId = newThread();
    harness.db.prepare("UPDATE tasks SET input_trust = 'untrusted', description = 'from outside' WHERE id = ?").run(threadId);
    const refused = await starter.preview(threadId, asked());
    expect(refused.externalText).toEqual({ title: 'Filter the list', description: 'from outside' });
    expect(codes(refused)).toEqual(['input_policy_deny']);
    harness.db.prepare("UPDATE project_servers SET input_policy = 'allow' WHERE project_id = 1").run();
    const first = await starter.preview(threadId, asked());
    harness.db.prepare("UPDATE tasks SET description = 'changed outside' WHERE id = ?").run(threadId);
    const second = await starter.preview(threadId, asked());
    expect(second.fingerprint).not.toBe(first.fingerprint);
  });

  it('refuses a thread that is archived, across projects, or at work in a Unit', async () => {
    const archived = newThread();
    harness.db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(archived);
    expect(codes(await starter.preview(archived, asked()))).toContain('thread_archived');
    const across = threads.create({ title: 'x', projectId: null }).id;
    await expect(starter.start(across, { ...asked(), fingerprint: '0'.repeat(64), requestId: randomUUID() }))
      .rejects.toMatchObject({ status: 400, code: 'project_required' });
    const busy = newThread();
    executing.add(busy);
    expect(codes(await starter.preview(busy, asked()))).toEqual(['run_active']);
    executing.clear();
    runs.start(busy, { unitId: null, serverName: 'local' });
    harness.db.prepare("UPDATE runs SET status = 'pending_approval' WHERE task_id = ?").run(busy);
    expect(codes(await starter.preview(busy, asked()))).toEqual(['run_active']);
  });

  it('takes a run up once after the hub went away between writing it and asking for its first step', async () => {
    const threadId = newThread();
    vi.spyOn(execution.runner, 'kickoff').mockResolvedValue(undefined);
    const run = await begin(threadId);
    expect(rows(run.id)).toEqual([]);
    vi.restoreAllMocks();
    execution.close();
    attach();
    const store = new SqliteStepsRunStore(harness.db);
    await recoverRuns(execution.runner, store.recoverable(), () => undefined);
    await recoverRuns(execution.runner, store.recoverable(), () => undefined);
    await handedOver(run.id, 'plan');
    expect(rows(run.id)).toHaveLength(1);
  });

  it('stops a run, keeps its worktree, and goes on in it or says why it cannot', async () => {
    const threadId = newThread();
    expect(codes(await starter.preview(threadId, asked({ workspace: 'continue' })))).toEqual(['no_previous_worktree']);
    const first = await begin(threadId);
    const plan = await handedOver(first.id, 'plan');
    const stops = Promise.all([starter.stop(threadId, first.id), starter.stop(threadId, first.id)]);
    // Its conversation is still being called off.
    expect(codes(await starter.preview(threadId, asked()))).not.toEqual([]);
    await stops;
    await starter.stop(threadId, first.id);
    expect(starter.progress(threadId, first.id)).toMatchObject({ status: 'failed', stoppedByPerson: true });
    expect(statusOf(first.id)).toBe('failed');
    expect(rowOf(first.id, 'plan')!.state).toBe('cancelled');
    await until(() => harness.sessions.service.detail(plan.sessionId!).turns[0].state === 'interrupted', 'the turn to be interrupted');
    const worktree = worktreeOf(first.id);
    const branch = git(worktree, 'branch', '--show-current').trim();
    fs.writeFileSync(path.join(worktree, 'kept.txt'), 'not committed');

    expect(codes(await starter.preview(threadId, asked()))).toEqual(['worktree_exists']);

    // A Unit execution would make the worktree anew: refused, with nothing written or removed.
    const unit = Object.assign(Object.create(ExecuteTaskUseCase.prototype) as object, {
      threadGate: new ThreadGate(threads, new KeyedMutex()),
      startingExecutions: new Map(),
      unclosedWindows: new Map(),
      unitRepo: { findById: () => ({ id: 1 }) },
      taskRepo: new SqliteTaskRepository(harness.db, null as never),
      serverRepo: harness.serverRepo,
      transportFactory: harness.transportFactory,
    }) as unknown as ExecuteTaskUseCase;
    const before = harness.db.prepare('SELECT * FROM runs ORDER BY id').all();
    await expect(unit.execute(1, threadId)).rejects.toMatchObject({ name: 'RunWorktreeKeptError', path: worktree });
    expect(harness.db.prepare('SELECT * FROM runs ORDER BY id').all()).toEqual(before);
    expect(fs.readFileSync(path.join(worktree, 'kept.txt'), 'utf8')).toBe('not committed');

    const preview = await starter.preview(threadId, asked({ workspace: 'continue' }));
    expect(preview.target.continues).toEqual({ path: worktree, branch, uncommittedFiles: 1, hasPullRequest: false });
    expect(codes(await starter.preview(threadId, asked({ workspace: 'continue', workBranch: 'other' })))).toEqual(['branch_changed']);
    const second = await begin(threadId, { workspace: 'continue' });
    await handedOver(second.id, 'plan');
    expect(worktreeOf(second.id)).toBe(worktree);
    expect(rows(second.id)).toHaveLength(1);
    expect(fs.existsSync(path.join(worktree, 'kept.txt'))).toBe(true);
    await starter.stop(threadId, second.id);

    git(worktree, 'checkout', '-b', 'elsewhere');
    expect(codes(await starter.preview(threadId, asked({ workspace: 'continue' })))).toEqual(['branch_changed']);
    git(worktree, 'checkout', branch);
    fs.rmSync(path.join(worktree, 'kept.txt'));
    git(worktree, 'commit', '--allow-empty', '-m', 'work');
    await removeWorktree(threadId, worktree);
    expect(codes(await starter.preview(threadId, asked({ workspace: 'continue' })))).toEqual(['worktree_missing']);
    expect(codes(await starter.preview(threadId, asked()))).toEqual(['branch_exists']);
    expect(codes(await starter.preview(threadId, asked({ workBranch: branch })))).toEqual([]);
  });

  it('starts nothing to go on in a folder that was cleared away while the start was being checked', async () => {
    const threadId = newThread();
    const first = await begin(threadId);
    await handedOver(first.id, 'plan');
    const worktree = worktreeOf(first.id);
    await execution.runner.stop({ taskId: threadId, runId: first.id });
    const preview = await starter.preview(threadId, asked({ workspace: 'continue' }));
    // The trust of the folder is asked twice while the run is made up, and once more right before it is written down.
    let asks = 0;
    whileTrustIsAsked(() => {
      asks += 1;
      if (asks === 3) runs.forgetWorktree(threadId, worktree);
    });

    await expect(starter.start(threadId, { ...asked({ workspace: 'continue' }), fingerprint: preview.fingerprint!, requestId: randomUUID() }))
      .rejects.toMatchObject({ code: 'worktree_missing' });
    expect(runCount(threadId)).toBe(1);
  });

  it('stops the run of a thread that is archived, and starts no next step', async () => {
    const threadId = newThread();
    const run = await begin(threadId);
    const plan = await handedOver(run.id, 'plan');
    const closer = new TaskThreadRunCloser({
      taskRepo: new SqliteTaskRepository(harness.db, new SqliteTaskTokenRepository(harness.db)),
      taskCleanupService: { assertWindowCloseable: () => {}, closeWindow: async () => {}, cleanup: async () => ({ kept: null }) },
      executeTaskUseCase: { stopByTaskId: () => false, stopSettled: async () => null },
      windowRepo: new SqliteWindowRepository(harness.db),
      log: { warn: () => {} },
      stopStepRuns: (taskId: number) => execution.runner.stopTask(taskId),
    } as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]);
    const gate = new ThreadGate(threads, new KeyedMutex());

    await new ThreadArchiveService(threads, closer, harness.sessions.putAway, gate).archive(threadId, OPERATOR_PRINCIPAL, { endConversations: true });

    expect(statusOf(run.id)).toBe('archived');
    expect(rows(run.id).map((row) => [row.stepId, row.state])).toEqual([['plan', 'cancelled']]);
    expect(harness.sessions.service.detail(plan.sessionId!).session.archivedAt).not.toBeNull();
  });

  it('gives a fingerprint only when the request and the workspace are both there and there is no problem', async () => {
    const threadId = newThread();
    const { request: _request, ...noRequest } = asked();
    const { workspace: _workspace, ...noWorkspace } = asked();
    const { request: _r, workspace: _w, ...neither } = asked();
    for (const [body, expected] of [
      [noRequest, ['request_required']], [noWorkspace, ['workspace_required']], [neither, ['workspace_required', 'request_required']],
    ] as const) {
      const preview = await starter.preview(threadId, body);
      expect(preview.fingerprint).toBeNull();
      expect(codes(preview)).toEqual(expected);
      expect(preview.steps).toHaveLength(3);
      expect(preview.previousWorktree).toBeNull();
    }
    expect((await starter.preview(threadId, asked())).fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect((await starter.preview(threadId, asked({ baseBranch: 'no-such-branch' }))).fingerprint).toBeNull();
  });

  it('says where each step stands, without the extra arguments of a profile or the repository', async () => {
    const threadId = newThread();
    harness.db.prepare('UPDATE tasks SET skip_pr = 1 WHERE id = ?').run(threadId);
    const run = await begin(threadId);
    const plan = await handedOver(run.id, 'plan');
    const atWork = starter.progress(threadId, run.id);
    expect(atWork).toMatchObject({ runId: run.id, active: true, stopping: false, held: false, request: asked().request });
    expect(atWork.steps.map((step) => [step.id, step.status, step.attempt, step.waitingItem])).toEqual([
      ['plan', 'running', 1, null], ['implement', 'pending', 0, null], ['review', 'pending', 0, null],
    ]);
    expect(atWork.steps[0].partners[0]).toMatchObject({ rowId: plan.id, sessionId: plan.sessionId, state: 'running' });

    report(plan);
    release('plan');
    await until(() => rowOf(run.id, 'plan')!.state === 'confirm', 'the plan to wait');
    expect(starter.progress(threadId, run.id).steps[0]).toMatchObject({ status: 'confirm', waitingItem: { source: 'run_step', id: String(plan.id) } });

    await starter.stop(threadId, run.id);
    const stopped = starter.progress(threadId, run.id);
    expect(stopped).toMatchObject({ active: false, unstopped: false });
    expect(stopped.steps.map((step) => [step.status, step.waitingItem])).toEqual([['stopped', null], ['not_run', null], ['not_run', null]]);
    const next = await starter.preview(threadId, asked({ workspace: 'continue' }));
    expect(next.previousWorktree).toMatchObject({ path: worktreeOf(run.id), serverName: 'local', skipPr: true });
    expect(() => starter.progress(newThread(), run.id)).toThrowError(expect.objectContaining({ code: 'run_not_found' }));
  });

  it('withdraws a start it has not had, and refuses it when it comes after', async () => {
    const threadId = newThread();
    const preview = await starter.preview(threadId, asked());
    const body = { ...asked(), fingerprint: preview.fingerprint!, requestId: randomUUID() };
    await expect(starter.withdraw(threadId, body.requestId)).resolves.toEqual({ run: null });
    await expect(starter.withdraw(threadId, body.requestId)).resolves.toEqual({ run: null });
    await expect(starter.start(threadId, body)).rejects.toMatchObject({ status: 409, code: 'start_withdrawn' });
    expect(runCount(threadId)).toBe(0);
    await expect(starter.start(threadId, { ...body, requestId: randomUUID() })).resolves.toMatchObject({ engine: 'steps' });
  });

  it('answers a withdrawal made while the start is under way with the run, once it is there', async () => {
    const threadId = newThread();
    const preview = await starter.preview(threadId, asked());
    const requestId = randomUUID();
    const starting = starter.start(threadId, { ...asked(), fingerprint: preview.fingerprint!, requestId });
    const withdrawn = starter.withdraw(threadId, requestId);
    const run = await starting;
    await expect(withdrawn).resolves.toMatchObject({ run: { id: run.id } });
    await expect(starter.withdraw(threadId, requestId)).resolves.toMatchObject({ run: { id: run.id } });
    expect(runCount(threadId)).toBe(1);
  });

  it('says nothing of the run of another thread to a withdrawal', async () => {
    const threadId = newThread();
    const preview = await starter.preview(threadId, asked());
    const body = { ...asked(), fingerprint: preview.fingerprint!, requestId: randomUUID() };
    const run = await starter.start(threadId, body);
    await expect(starter.withdraw(newThread(), body.requestId)).resolves.toEqual({ run: null });
    // Nor does it touch the start of the thread it is of.
    await expect(starter.start(threadId, body)).resolves.toMatchObject({ id: run.id });
  });

  it('keeps what a stop came to where the screens cannot be told', async () => {
    const threadId = newThread();
    const run = await begin(threadId);
    await handedOver(run.id, 'plan');
    failAnnouncing();
    await expect(starter.stop(threadId, run.id)).resolves.toBeUndefined();
  });

  it('tells the screens when a stop is over, also one that was not seen through', async () => {
    const threadId = newThread();
    const run = await begin(threadId);
    await handedOver(run.id, 'plan');
    const failing = vi.spyOn(execution.runner, 'stopAndSettle').mockResolvedValue(['step "plan" (W-1): still at work']);
    announced.length = 0;
    await expect(starter.stop(threadId, run.id)).rejects.toMatchObject({ code: 'steps_still_running' });
    expect(announced).toContainEqual([threadId, null]);
    failing.mockRestore();
    announced.length = 0;
    await starter.stop(threadId, run.id);
    expect(announced).toContainEqual([threadId, null]);
  });

  it('answers over HTTP to the operator only, and says nothing of another thread\'s run or a Unit run', async () => {
    const threadId = newThread();
    let principal: unknown = OPERATOR_PRINCIPAL;
    const app = Fastify();
    app.addHook('onRequest', async (request) => { request.principal = principal as never; });
    await app.register(workflowRunRoutes, { starter });
    const post = (url: string, payload?: object) => app.inject({ method: 'POST', url, payload });
    const preview = await post(`/api/threads/${threadId}/workflow-runs/preview`, asked());
    expect(preview.statusCode).toBe(200);
    const started = await post(`/api/threads/${threadId}/workflow-runs`, { ...asked(), fingerprint: preview.json().fingerprint, requestId: randomUUID() });
    expect(started.statusCode).toBe(201);
    const runId = started.json().run.id;
    expect((await post(`/api/threads/${newThread()}/workflow-runs/${runId}/stop`)).json()).toMatchObject({ code: 'run_not_found' });
    expect((await post('/api/threads/999999/workflow-runs/preview', asked())).statusCode).toBe(404);
    for (const refused of [{ class: 'task', taskId: threadId }, { class: 'session', sessionId: 1 }, { class: 'client', scope: 'read', clientId: 'c' }]) {
      principal = refused;
      expect((await post(`/api/threads/${threadId}/workflow-runs/${runId}/stop`)).statusCode).toBe(403);
      expect((await post(`/api/threads/${threadId}/workflow-runs/preview`, asked())).statusCode).toBe(403);
      expect((await app.inject(`/api/threads/${threadId}/workflow-runs/${runId}`)).statusCode).toBe(403);
      expect((await post(`/api/threads/${threadId}/workflow-runs/withdraw`, { requestId: randomUUID() })).statusCode).toBe(403);
    }
    principal = OPERATOR_PRINCIPAL;
    expect((await app.inject(`/api/threads/${threadId}/workflow-runs/${runId}`)).json()).toMatchObject({ runId, active: true });
    expect((await post(`/api/threads/${threadId}/workflow-runs/withdraw`, { requestId: randomUUID() })).json()).toEqual({ run: null });
    expect((await post(`/api/threads/${threadId}/workflow-runs/${runId}/stop`)).json()).toEqual({ ok: true });
    const legacy = newThread();
    const unitRun = runs.start(legacy, { unitId: null, serverName: 'local' });
    expect((await post(`/api/threads/${legacy}/workflow-runs/${unitRun.runId}/stop`)).statusCode).not.toBe(200);
    await app.close();
  });
});
