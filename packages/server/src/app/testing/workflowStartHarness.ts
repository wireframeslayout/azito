// The hub's workflow start over a real git repository, real runner processes and a fake `claude`.
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { expect, vi } from 'vitest';
import type { WorkflowRunPreview, WorkflowRunStart } from '@azito/contract';
import { createStepExecution, type BatchExecutionDeps, type StepExecution } from '../createStepExecution';
import { testHubGitSupport } from '../../modules/git/testHubGitSupport';
import { DEFAULT_BATCH_TIMING } from '../../modules/workflows/batch/BatchCoordinator';
import { BatchMerge, DEFAULT_MERGE_TIMEOUT_MS } from '../../modules/workflows/batch/BatchMerge';
import { SqliteRunItemRepository } from '../../modules/workflows/batch/SqliteRunItemRepository';
import type { GitProviderService } from '../../modules/git/providers/GitProviderService';
import { projectFolderRefusal } from '../projectFolderRefusal';
import { KeyedMutex } from '../../shared/keyedMutex';
import { GitDiffService } from '../../modules/git/GitDiffService';
import { waitUntilFree } from '../../modules/git/waitUntilFree';
import { WorktreeServiceFactory } from '../../modules/git/WorktreeServiceFactory';
import type { IContentExtractor } from '../../modules/llm/ContentExtractor';
import { SqliteExecutionProfileRepository } from '../../modules/profiles/SqliteExecutionProfileRepository';
import { SqliteProjectRepository } from '../../modules/projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../../modules/projects/SqliteProjectServerRepository';
import type { RunRef } from '../../modules/runs/Run';
import { SqliteRunRepository } from '../../modules/runs/SqliteRunRepository';
import { createFixture, destroyFixture, startHarness, until, type Fixture, type Harness } from '../../modules/sessions/testing/sessionHarness';
import { SqliteSessionRepository } from '../../modules/sessions/SqliteSessionRepository';
import { StartLocationPolicy } from '../../modules/sessions/StartLocationPolicy';
import { SidekickPackageLoader } from '../../modules/sidekicks/SidekickPackageLoader';
import { SqliteTaskRepository } from '../../modules/tasks/SqliteTaskRepository';
import { SqliteWindowRepository } from '../../modules/windows/SqliteWindowRepository';
import { SqliteThreadRepository } from '../../modules/threads/SqliteThreadRepository';
import { ThreadGate } from '../../modules/threads/ThreadGate';
import { SqliteStepSessionRepository } from '../../modules/workflows/steps/runtime/SqliteStepSessionRepository';
import { StepReports } from '../../modules/workflows/steps/runtime/StepReports';
import { SqliteRunStepRepository } from '../../modules/workflows/steps/SqliteRunStepRepository';
import { SqliteStepsRunStore } from '../../modules/workflows/steps/SqliteStepsRunStore';
import { WorkflowLoader } from '../../modules/workflows/WorkflowLoader';
import { WorkflowRunStarter } from '../../modules/workflows/start/WorkflowRunStarter';

export let fixture: Fixture;
export let harness: Harness;
export let execution: StepExecution;
export let starter: WorkflowRunStarter;
/** The one lock of the hub's threads: what starts and what deletes take it. */
export let gate: ThreadGate;
export let runs: SqliteRunRepository;
export let threads: SqliteThreadRepository;
export let profiles: SqliteExecutionProfileRepository;
export let announced: Array<[number, string | null]>;
let announcingFails = false;
export const failAnnouncing = (): void => { announcingFails = true; };
export let executing: Set<number>;

export const git = (cwd: string, ...args: string[]): string => execFileSync(
  'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' },
);
export const flag = (name: string): string => path.join(fixture.root, name);
export const release = (name: string): void => fs.writeFileSync(flag(name), '');

export const WORKFLOW = `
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

export function writeSkill(name: string, body: string): void {
  const dir = path.join(fixture.root, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\n\n${body}\n`);
}

export async function setUp(): Promise<void> {
  fixture = createFixture();
  git(fixture.project, 'init', '-b', 'main');
  git(fixture.project, 'commit', '--allow-empty', '-m', 'init');
  fs.mkdirSync(path.join(fixture.root, 'workflows'));
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'flow.toml'), WORKFLOW);
  writeSkill('plan-skill', `hold:${flag('plan')} {{task.description}}`);
  writeSkill('impl-skill', `hold:${flag('implement')}`);
  writeSkill('review-skill', `hold:${flag('review')}`);
  harness = await startHarness(fixture, { assertProjectOpen: (projectId) => gate.assertProjectOpen(projectId) });
  await harness.sessions.service.trust(1, 'local', fixture.project);
  announced = [];
  announcingFails = false;
  duringResourceCheck = () => undefined;
  runChanged = () => undefined;
  findPullRequest = async () => null;
  createPullRequest = async () => { throw new Error('no PR is expected to be opened'); };
  getBranchHeadSha = async () => null;
  hubHasKey = true;
  duringTrustCheck = () => undefined;
  executing = new Set();
  attach();
}

export async function tearDown(): Promise<void> {
  vi.restoreAllMocks();
  execution.close();
  harness.close();
  await destroyFixture(fixture);
}

/** Run while a start is measuring the machine's resources. */
/** What the git provider of the hub answers when asked for a branch's pull request. */
export let findPullRequest: GitProviderService['findPullRequestByBranch'] = async () => null;
export function setFindPullRequest(next: GitProviderService['findPullRequestByBranch']): void {
  findPullRequest = next;
}

export let createPullRequest: GitProviderService['createPullRequest'] = async () => { throw new Error('no PR is expected to be opened'); };
export function setCreatePullRequest(next: GitProviderService['createPullRequest']): void { createPullRequest = next; }
export let getBranchHeadSha: GitProviderService['getBranchHeadSha'] = async () => null;
export function setGetBranchHeadSha(next: GitProviderService['getBranchHeadSha']): void { getBranchHeadSha = next; }
export let hubHasKey = true;
export function setHubHasKey(next: boolean): void { hubHasKey = next; }

export let duringResourceCheck: () => void | Promise<void> = () => undefined;
export function whileResourcesAreMeasured(work: () => void): void { duringResourceCheck = work; }

/** Told of every change of a run, as the hub tells what waits for one. */
let runChanged: (run: RunRef) => void = () => undefined;
export function whenRunChanges(work: (run: RunRef) => void): void { runChanged = work; }
/** Run while a start asks whether the project's folder is trusted, after the answer is found. */
let duringTrustCheck: () => void = () => undefined;
export function whileTrustIsAsked(work: () => void): void { duringTrustCheck = work; }

/** What a test of the batches puts in place of the hub's merge and intervals. */
export type TestBatch = Pick<BatchExecutionDeps, 'merge' | 'timing'>;

/** The hub's parts over the harness, as `wiring.ts` puts them together. */
export function attach(batch?: TestBatch): void {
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
  gate = new ThreadGate(threads, new KeyedMutex());
  const carried: TestBatch = batch ?? {
    merge: new BatchMerge({
      db,
      serverRepo: harness.serverRepo,
      transportFactory: harness.transportFactory,
      hooksArgs: testHubGitSupport(fixture.root).hooksPathArgs(),
      hubGitIdentity: null,
      timeoutMs: DEFAULT_MERGE_TIMEOUT_MS,
      warn: () => undefined,
    }),
    timing: DEFAULT_BATCH_TIMING,
  };
  execution = createStepExecution({
    folders: { assertStays: () => {} },
    batch: { ...carried, gate, starter: () => starter },
    db,
    pullRequests: {
      projectRepo: new SqliteProjectRepository(db, new SqliteWindowRepository(db)),
      gitProvider: {
        findPullRequestByBranch: (repo, branch) => findPullRequest(repo, branch),
        createPullRequest: (repo, params) => createPullRequest(repo, params),
        getBranchHeadSha: (repo, branch) => getBranchHeadSha(repo, branch),
        getDefaultBranch: async () => 'main',
        updatePullRequestBody: async () => {},
        hasCredential: () => hubHasKey,
      },
    },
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
    changed: (run, moved) => {
      if (moved) announced.push([run.taskId, moved]);
      runChanged(run);
    },
    timing: { quietMs: 300, scheduleMs: 60_000, retryMs: 200, haltMs: process.platform === 'win32' ? 10_000 : 2000, stopMs: 40_000 },
  });
  const folderRefusal = projectFolderRefusal(new StartLocationPolicy({
    serverRepo: harness.serverRepo, projectServerRepo, transportFactory: harness.transportFactory, worktreeServiceFactory,
  }), new SqliteSessionRepository(db));
  starter = new WorkflowRunStarter({
    gitProvider: { hasCredential: () => hubHasKey },
    db,
    folders: { assertStays: () => {} },
    items: new SqliteRunItemRepository(db),
    threads,
    tasks,
    runs,
    store: new SqliteStepsRunStore(db),
    rows: new SqliteRunStepRepository(db),
    runner: execution.runner,
    gate,
    resourceGuard: { check: async () => { await duringResourceCheck(); return { ok: true, skipped: null } as never; } },
    isExecuting: (taskId) => executing.has(taskId),
    announce: (threadId, status) => {
      if (announcingFails) throw new Error('nobody to tell');
      announced.push([threadId, status]);
    },
    projectRepo: new SqliteProjectRepository(db, new SqliteWindowRepository(db)),
    projectServerRepo,
    serverRepo: harness.serverRepo,
    projectSecretRepo: { findByProject: () => [] },
    folderRefusal: async (projectId, serverName) => {
      const refusal = await folderRefusal(projectId, serverName);
      duringTrustCheck();
      return refusal;
    },
    transportFactory: harness.transportFactory,
    worktreeServiceFactory,
    workflowLoader: new WorkflowLoader({ builtin: path.join(fixture.root, 'workflows'), global: path.join(fixture.root, 'user-workflows') }),
    profiles,
    sidekickLoader,
  });
}

export const newThread = (): number => threads.create({ title: 'Filter the list', projectId: 1 }).id;
/** A start body without what the preview and the sender add. */
type Asked = Omit<WorkflowRunStart, 'fingerprint' | 'requestId'>;

export const asked = (more: Partial<Asked> = {}): Asked => (
  { workflow: 'flow', defaultProfile: 'std', workspace: 'new', baseBranch: 'main', request: 'Filter by date', ...more }
);
export const codes = (preview: WorkflowRunPreview): string[] => preview.problems.map((found) => found.code);

export async function begin(threadId: number, more: Partial<Asked> = {}, requestId: string = randomUUID()) {
  const preview = await starter.preview(threadId, asked(more));
  expect(preview.problems).toEqual([]);
  return starter.start(threadId, { ...asked(more), fingerprint: preview.fingerprint!, requestId });
}

export interface Row { id: number; stepId: string; state: string; sessionId: number | null; commandId: string | null; code: string | null }
export const rows = (runId: number): Row[] => harness.db.prepare(`SELECT id, step_id AS stepId, state, session_id AS sessionId,
  command_id AS commandId, report_code AS code FROM run_steps WHERE run_id = ? ORDER BY id`).all(runId) as Row[];
export const rowOf = (runId: number, stepId: string): Row | undefined => rows(runId).filter((row) => row.stepId === stepId).at(-1);
export const statusOf = (runId: number): string => (harness.db.prepare('SELECT status FROM runs WHERE id = ?').get(runId) as { status: string }).status;
export const runCount = (threadId: number): number => (harness.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE task_id = ? AND engine = 'steps'").get(threadId) as { n: number }).n;
export const worktreeOf = (runId: number): string => (harness.db.prepare('SELECT worktree_path AS path FROM runs WHERE id = ?').get(runId) as { path: string }).path;

export const HANDED_OVER_MS = process.platform === 'win32' ? 75_000 : 30_000;

export async function handedOver(runId: number, stepId: string): Promise<Row> {
  await until(() => {
    const row = rowOf(runId, stepId);
    if (!row?.commandId) return false;
    const state = harness.sessions.service.progress(row.sessionId!, row.commandId).turn?.state;
    return state === 'running' || state === 'completed';
  }, `${stepId} to be handed over`, HANDED_OVER_MS);
  return rowOf(runId, stepId)!;
}

/**
 * A person removing the worktree of a stopped run. The conversation's idle process is in it, and Windows removes a folder
 * only once no process is: that is waited for.
 */
export async function removeWorktree(threadId: number, worktree: string): Promise<void> {
  await execution.runner.stopAndLetGo(threadId);
  expect(await waitUntilFree(harness.transportFactory.getFileOps(harness.serverRepo.findByName('local')!), worktree, { timeoutMs: 30_000, everyMs: 200 })).toBe(true);
  git(fixture.project, 'worktree', 'remove', worktree);
}

export function report(row: Row): void {
  new StepReports(new SqliteStepSessionRepository(harness.db), new SqliteStepsRunStore(harness.db))
    .report(row.sessionId!, { code: row.code!, outcome: 'done', summary: `${row.stepId} is done` });
}
