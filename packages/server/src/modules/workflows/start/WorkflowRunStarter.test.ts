// Starting and stopping a workflow run of a thread, with the hub's own parts, real git, real runner processes and a fake
// `claude`.
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';
import { createStepExecution, type StepExecution } from '../../../app/createStepExecution';
import { projectFolderRefusal } from '../../../app/projectFolderRefusal';
import { KeyedMutex } from '../../../shared/keyedMutex';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { GitDiffService } from '../../git/GitDiffService';
import { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import type { IContentExtractor } from '../../llm/ContentExtractor';
import { SqliteExecutionProfileRepository } from '../../profiles/SqliteExecutionProfileRepository';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import type { RunRef } from '../../runs/Run';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { createFixture, destroyFixture, startHarness, until, type Fixture, type Harness } from '../../sessions/testing/sessionHarness';
import { SqliteSessionRepository } from '../../sessions/SqliteSessionRepository';
import { StartLocationPolicy } from '../../sessions/StartLocationPolicy';
import { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import { ExecuteTaskUseCase } from '../../tasks/execution/ExecuteTaskUseCase';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { TaskThreadRunCloser } from '../../tasks/TaskThreadRunCloser';
import { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { ThreadGate } from '../../threads/ThreadGate';
import { recoverRuns } from '../steps/recovery/recoverRuns';
import { SqliteStepSessionRepository } from '../steps/runtime/SqliteStepSessionRepository';
import { StepReports } from '../steps/runtime/StepReports';
import { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import { WorkflowLoader } from '../WorkflowLoader';
import { WorkflowRunStarter } from './WorkflowRunStarter';
import workflowRunRoutes from './workflowRunRoutes';

const SECRET_ARG = '--do-not-show';

let fixture: Fixture;
let harness: Harness;
let execution: StepExecution;
let starter: WorkflowRunStarter;
let runs: SqliteRunRepository;
let threads: SqliteThreadRepository;
let profiles: SqliteExecutionProfileRepository;
let announced: Array<[number, string]>;
let executing: Set<number>;

const git = (cwd: string, ...args: string[]): string => execFileSync(
  'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' },
);
const flag = (name: string): string => path.join(fixture.root, name);
const release = (name: string): void => fs.writeFileSync(flag(name), '');

const WORKFLOW = `
name = "flow"
label = "Flow"
description = "plan, implement, review"

[input]
kind = "request"
label = "request"
required = true

[trigger]
allow = ["now"]
default = "now"
events = []

[target]
many = false

[run]
each = "subthread"
when_waiting = "start_next"
max_parallel = 1

[[steps]]
id = "plan"
skill = "plan-skill"
confirm = true

[[steps]]
id = "implement"
skill = "impl-skill"
writes = true

[[steps]]
id = "review"
skill = "review-skill"
conversation = "new"
`;

function writeSkill(name: string, body: string): void {
  const dir = path.join(fixture.root, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\n\n${body}\n`);
}

beforeEach(async () => {
  fixture = createFixture();
  git(fixture.project, 'init', '-b', 'main');
  git(fixture.project, 'commit', '--allow-empty', '-m', 'init');
  fs.mkdirSync(path.join(fixture.root, 'workflows'));
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'flow.toml'), WORKFLOW);
  writeSkill('plan-skill', `hold:${flag('plan')} {{task.description}}`);
  writeSkill('impl-skill', `hold:${flag('implement')}`);
  writeSkill('review-skill', `hold:${flag('review')}`);
  harness = await startHarness(fixture, {});
  await harness.sessions.service.trust(1, 'local', fixture.project);
  announced = [];
  executing = new Set();
  attach();
});

afterEach(async () => {
  vi.restoreAllMocks();
  execution.close();
  harness.close();
  await destroyFixture(fixture);
});

/** The hub's parts over the harness, as `wiring.ts` puts them together. */
function attach(): void {
  const { db } = harness;
  const tasks = new SqliteTaskRepository(db, null as never);
  const sidekickLoader = new SidekickPackageLoader(path.join(fixture.root, 'skills'), path.join(fixture.root, 'user-skills'));
  const worktreeServiceFactory = new WorktreeServiceFactory();
  const projectServerRepo = new SqliteProjectServerRepository(db);
  runs = new SqliteRunRepository(db);
  threads = new SqliteThreadRepository(db);
  profiles = new SqliteExecutionProfileRepository(db);
  if (!profiles.findByName('std')) {
    profiles.create({ name: 'std', label: 'std', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
  }
  execution = createStepExecution({
    db,
    sessions: harness.sessions,
    taskRepo: tasks,
    serverRepo: harness.serverRepo,
    transportFactory: harness.transportFactory,
    worktreeServiceFactory,
    git: new GitDiffService(harness.transportFactory),
    hubGitIdentity: null,
    localHomes: { claudeConfigDir: null, codexHome: null },
    contentExtractor: { generateSlug: async () => 'slug' } as unknown as IContentExtractor,
    dataDir: fixture.dataDir,
    warn: () => undefined,
    changed: (run, moved) => { if (moved) announced.push([run.taskId, moved]); },
    timing: { quietMs: 300, scheduleMs: 60_000, retryMs: 200, haltMs: process.platform === 'win32' ? 10_000 : 2000, stopMs: 40_000 },
  });
  starter = new WorkflowRunStarter({
    threads,
    tasks,
    runs,
    store: new SqliteStepsRunStore(db),
    runner: execution.runner,
    gate: new ThreadGate(threads, new KeyedMutex()),
    resourceGuard: { check: async () => ({ ok: true, skipped: null }) as never },
    isExecuting: (taskId) => executing.has(taskId),
    announce: (threadId, status) => announced.push([threadId, status]),
    projectRepo: new SqliteProjectRepository(db, new SqliteWindowRepository(db)),
    projectServerRepo,
    serverRepo: harness.serverRepo,
    projectSecretRepo: { findByProject: () => [] },
    folderRefusal: projectFolderRefusal(new StartLocationPolicy({
      serverRepo: harness.serverRepo, projectServerRepo, transportFactory: harness.transportFactory, worktreeServiceFactory,
    }), new SqliteSessionRepository(db)),
    transportFactory: harness.transportFactory,
    worktreeServiceFactory,
    workflowLoader: new WorkflowLoader({ builtin: path.join(fixture.root, 'workflows'), global: path.join(fixture.root, 'user-workflows') }),
    profiles,
    sidekickLoader,
  });
}

const newThread = (): number => threads.create({ title: 'Filter the list', projectId: 1 }).id;
const asked = (more: Partial<WorkflowRunRequest> = {}): WorkflowRunRequest => (
  { workflow: 'flow', defaultProfile: 'std', workspace: 'new', baseBranch: 'main', request: 'Filter by date', ...more }
);
const codes = (preview: WorkflowRunPreview): string[] => preview.problems.map((found) => found.code);

async function begin(threadId: number, more: Partial<WorkflowRunRequest> = {}, requestId: string = randomUUID()) {
  const preview = await starter.preview(threadId, asked(more));
  expect(preview.problems).toEqual([]);
  return starter.start(threadId, { ...asked(more), fingerprint: preview.fingerprint!, requestId });
}

interface Row { id: number; stepId: string; state: string; sessionId: number | null; commandId: string | null; code: string | null }
const rows = (runId: number): Row[] => harness.db.prepare(`SELECT id, step_id AS stepId, state, session_id AS sessionId,
  command_id AS commandId, report_code AS code FROM run_steps WHERE run_id = ? ORDER BY id`).all(runId) as Row[];
const rowOf = (runId: number, stepId: string): Row | undefined => rows(runId).filter((row) => row.stepId === stepId).at(-1);
const statusOf = (runId: number): string => (harness.db.prepare('SELECT status FROM runs WHERE id = ?').get(runId) as { status: string }).status;
const runCount = (threadId: number): number => (harness.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE task_id = ? AND engine = 'steps'").get(threadId) as { n: number }).n;
const worktreeOf = (runId: number): string => (harness.db.prepare('SELECT worktree_path AS path FROM runs WHERE id = ?').get(runId) as { path: string }).path;

const HANDED_OVER_MS = process.platform === 'win32' ? 75_000 : 30_000;

async function handedOver(runId: number, stepId: string): Promise<Row> {
  await until(() => {
    const row = rowOf(runId, stepId);
    if (!row?.commandId) return false;
    const state = harness.sessions.service.progress(row.sessionId!, row.commandId).turn?.state;
    return state === 'running' || state === 'completed';
  }, `${stepId} to be handed over`, HANDED_OVER_MS);
  return rowOf(runId, stepId)!;
}

function report(row: Row): void {
  new StepReports(new SqliteStepSessionRepository(harness.db), new SqliteStepsRunStore(harness.db))
    .report(row.sessionId!, { code: row.code!, outcome: 'done', summary: `${row.stepId} is done` });
}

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
    expect(codes(await starter.preview(threadId, asked()))).toContain('run_active');
    await stops;
    await starter.stop(threadId, first.id);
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
    expect(preview.target.continues).toEqual({ path: worktree, branch, uncommittedFiles: 1 });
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
    git(fixture.project, 'worktree', 'remove', worktree);
    expect(codes(await starter.preview(threadId, asked({ workspace: 'continue' })))).toEqual(['worktree_missing']);
    expect(codes(await starter.preview(threadId, asked()))).toEqual(['branch_exists']);
    expect(codes(await starter.preview(threadId, asked({ workBranch: branch })))).toEqual([]);
  });

  it('stops the run of a thread that is archived, and starts no next step', async () => {
    const threadId = newThread();
    const run = await begin(threadId);
    const plan = await handedOver(run.id, 'plan');
    const closer = new TaskThreadRunCloser({
      taskRepo: new SqliteTaskRepository(harness.db, new SqliteTaskTokenRepository(harness.db)),
      taskCleanupService: { assertWindowCloseable: () => {}, closeWindow: async () => {}, cleanup: async () => {} },
      executeTaskUseCase: { stopByTaskId: () => false },
      windowRepo: new SqliteWindowRepository(harness.db),
      log: { warn: () => {} },
      stopStepsRun: (stopped: RunRef) => execution.runner.stop(stopped),
    } as unknown as ConstructorParameters<typeof TaskThreadRunCloser>[0]);
    const gate = new ThreadGate(threads, new KeyedMutex());

    await new ThreadArchiveService(threads, closer, harness.sessions.putAway, gate).archive(threadId, OPERATOR_PRINCIPAL, { endConversations: true });

    expect(statusOf(run.id)).toBe('archived');
    expect(rows(run.id).map((row) => [row.stepId, row.state])).toEqual([['plan', 'cancelled']]);
    expect(harness.sessions.service.detail(plan.sessionId!).session.archivedAt).not.toBeNull();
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
    }
    principal = OPERATOR_PRINCIPAL;
    expect((await post(`/api/threads/${threadId}/workflow-runs/${runId}/stop`)).json()).toEqual({ ok: true });
    const legacy = newThread();
    const unitRun = runs.start(legacy, { unitId: null, serverName: 'local' });
    expect((await post(`/api/threads/${legacy}/workflow-runs/${unitRun.runId}/stop`)).statusCode).not.toBe(200);
    await app.close();
  });
});
