// Automations over the hub's own parts: a real database, a real git repository and the routes.
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AutomationCreate, AutomationPreviewView, AutomationView } from '@azito/contract';
import { projectFolderRefusal } from '../../app/projectFolderRefusal';
import { fixture, git, harness, newThread, profiles, runs, setUp, tearDown, threads, gate, writeSkill } from '../../app/testing/workflowStartHarness';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import { SqliteProjectRepository } from '../projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../projects/SqliteProjectServerRepository';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { StartLocationPolicy } from '../sessions/StartLocationPolicy';
import { SidekickPackageLoader } from '../sidekicks/SidekickPackageLoader';
import { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import { ThreadConversations } from '../threads/ThreadConversations';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { describeRun } from '../workflows/start/describeRun';
import { WorkflowLoader } from '../workflows/WorkflowLoader';
import { AutomationPreview } from './AutomationPreview';
import { AutomationService } from './AutomationService';
import { AutomationTrial } from './AutomationTrial';
import automationRoutes from './routes';
import { hashAutomationSettings } from './settingsFingerprint';
import { SqliteAutomationRepository } from './SqliteAutomationRepository';
import { IssueBaseline } from './issues/enableBaseline';
import { SqliteAutomationIssueRepository } from './issues/SqliteAutomationIssueRepository';
import { FakeIssues } from './testing/fakeIssues';
import { fireParts, newWorld } from './testing/fireParts';

const AUTO = `
name = "auto"
label = "Auto"

[input]
kind = "request"
label = "request"
required = true

[trigger]
allow = ["now", "schedule", "event"]
default = "now"
events = ["issue.labeled"]

[run]
each = "subthread"
max_parallel = 2

[[steps]]
id = "plan"
skill = "plan-skill"
`;

let app: FastifyInstance;
let repositoryId: number;
let recorded: { event: string; detail: unknown }[];
let isPublic: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
let secrets: string[];
let sidekickLoader: SidekickPackageLoader;
let sources: Omit<ConstructorParameters<typeof AutomationPreview>[0], 'baseline'>;

const workflowFile = (name: string) => path.join(fixture.root, 'workflows', `${name}.toml`);

beforeEach(async () => {
  await setUp();
  const { db } = harness;
  fs.writeFileSync(workflowFile('auto'), AUTO);
  fs.writeFileSync(workflowFile('many'), AUTO.replace('name = "auto"', 'name = "many"').replace('[run]', '[target]\nmany = true\n\n[run]')
    .replace('id = "plan"\nskill = "plan-skill"', 'id = "items"\nkind = "threads"\nworkflow = "auto"'));
  fs.writeFileSync(workflowFile('merge-fix'), AUTO.replace('name = "auto"', 'name = "merge-fix"'));
  fs.writeFileSync(workflowFile('part'), AUTO.replace('name = "auto"', 'name = "part"\nstandalone = false'));
  const projectRepo = new SqliteProjectRepository(db, new SqliteWindowRepository(db));
  repositoryId = projectRepo.addRepository(1, 'https://github.com/owner/repo', 'repo', 'github', 'owner', 'repo');
  const projectServerRepo = new SqliteProjectServerRepository(db);
  const worktreeServiceFactory = new WorktreeServiceFactory();
  sidekickLoader = new SidekickPackageLoader(path.join(fixture.root, 'skills'), path.join(fixture.root, 'user-skills'));
  recorded = [];
  isPublic = vi.fn(async () => false);
  secrets = [];
  const repo = new SqliteAutomationRepository(db);
  const auditLog = { record: (entry: { event: string; detail?: unknown }) => { recorded.push({ event: entry.event, detail: entry.detail }); return recorded.length; } };
  const workflowLoader = new WorkflowLoader({ builtin: path.join(fixture.root, 'workflows'), global: path.join(fixture.root, 'user-workflows') });
  const gitProvider = { isPublicRepository: isPublic, getUserByLogin: async () => null };
  sources = {
    repo, threads, runs, projectRepo, projectServerRepo, serverRepo: harness.serverRepo, projectSecretRepo: { findByProject: () => secrets.map((name) => ({ name })) as never },
    folderRefusal: projectFolderRefusal(new StartLocationPolicy({
      serverRepo: harness.serverRepo, projectServerRepo, transportFactory: harness.transportFactory, worktreeServiceFactory,
    }), new SqliteSessionRepository(db)),
    transportFactory: harness.transportFactory, worktreeServiceFactory, workflowLoader, profiles, sidekickLoader, gitProvider, auditLog,
  };
  const baseline = new IssueBaseline({
    reader: new FakeIssues(), projectRepo, issues: new SqliteAutomationIssueRepository(db), warn: () => undefined,
  });
  const preview = new AutomationPreview({ ...sources, baseline });
  const { fires, runner, cleanup, issues } = fireParts(newWorld(), preview);
  const service = new AutomationService({
    repo, fires, runner, cleanup, threads, gate, projectRepo, workflowLoader, gitProvider, auditLog, notificationBus: { emit: () => undefined },
    preview, issues, baseline, now: () => Date.now(),
  });
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    const header = request.headers['x-principal'];
    request.principal = typeof header === 'string' ? JSON.parse(header) as Principal : OPERATOR_PRINCIPAL;
  });
  const trial = new AutomationTrial({ ...sources, runs, fires, runner, reader: new FakeIssues(), gate, now: () => 0 });
  await app.register(automationRoutes, { service, preview, trial });
});

afterEach(async () => {
  await app.close();
  await tearDown();
});

const fixed = (more: Record<string, unknown> = {}): AutomationCreate => ({
  projectId: 1, name: 'Nightly', workflow: 'auto', defaultProfile: 'std',
  trigger: { kind: 'schedule', days: 'daily', times: ['09:00'], timeZone: 'Asia/Tokyo' },
  target: { kind: 'fixed', request: 'Look for stale files' }, ...more,
} as AutomationCreate);

const issues = (labels: string[] = ['ready'], more: Record<string, unknown> = {}): AutomationCreate => fixed({
  trigger: { kind: 'issue' }, target: { kind: 'issues', repositoryId, labels, allowedAuthors: [] }, ...more,
});

const post = (body: unknown) => app.inject({ method: 'POST', url: '/api/automations', payload: body as object });
const created = async (body: AutomationCreate = fixed()): Promise<AutomationView> => {
  const answered = await post(body);
  expect(answered.json()).toMatchObject({ rev: 1 });
  return answered.json() as AutomationView;
};
const previewOf = async (id: number): Promise<AutomationPreviewView> => (await app.inject({ method: 'POST', url: `/api/automations/${id}/preview` })).json();
const codes = (preview: AutomationPreviewView) => preview.problems.map((found) => found.code);
const count = () => harness.db.prepare('SELECT COUNT(*) FROM automations').pluck().get();
const threadCount = () => harness.db.prepare('SELECT COUNT(*) FROM tasks').pluck().get();

const updateBody = (automation: AutomationView, more: Record<string, unknown> = {}) => {
  const { name, workflow, defaultProfile, serverName, baseBranch, trigger, target, maxParallel, rev } = automation;
  return { name, workflow, defaultProfile, serverName, baseBranch, trigger, target, maxParallel, rev, ...more };
};

describe('automations', { timeout: 120_000 }, () => {
  it('makes a thread with the automation, keeps lists in one order and takes the workflow\'s number at once', async () => {
    const automation = await created(fixed({
      trigger: { kind: 'schedule', days: [5, 1, 5], times: ['18:00', '09:00', '18:00'], timeZone: 'Asia/Tokyo' },
    }));
    expect(automation).toMatchObject({
      enabled: false, maxParallel: 2, serverName: null, baseBranch: null,
      trigger: { days: [1, 5], times: ['09:00', '18:00'] }, nextRunAt: expect.any(String),
    });
    expect(threads.find(automation.threadId)).toMatchObject({ title: 'Nightly', projectId: 1, parentId: null });
    expect((await app.inject(`/api/automations?threadId=${automation.threadId}`)).json().automations).toHaveLength(1);
    expect((await app.inject('/api/automations?projectId=2')).json().automations).toEqual([]);
    expect(recorded.map((entry) => entry.event)).toEqual(['automation.created']);
    expect(JSON.stringify(recorded)).not.toContain('stale files');
  });

  it('attaches to a thread of the project that is free, also one at work, and to no other', async () => {
    const threadId = newThread();
    runs.start(threadId, { unitId: null, serverName: 'local' });
    expect((await created(fixed({ threadId }))).threadId).toBe(threadId);

    const sub = threads.create({ title: 'sub', projectId: 1, parentId: threadId }).id;
    const archived = newThread();
    harness.db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(archived);
    harness.db.exec("INSERT INTO projects (id, name, slug) VALUES (2, 'other', 'other')");
    const elsewhere = threads.create({ title: 'x', projectId: 2 }).id;
    const across = threads.create({ title: 'x', projectId: null }).id;
    const before = threadCount();
    for (const [target, code] of [
      [threadId, 'thread_has_automation'], [sub, 'thread_is_subthread'], [archived, 'thread_archived'],
      [elsewhere, 'project_mismatch'], [across, 'project_mismatch'], [9999, 'thread_not_found'],
    ] as const) {
      expect((await post(fixed({ threadId: target }))).json()).toMatchObject({ code });
    }
    expect([count(), threadCount()]).toEqual([1, before]);
  });

  it('keeps a chat\'s thread it is attached to when the last chat is put away', async () => {
    const conversations = new ThreadConversations(harness.db);
    let chatThread = 0;
    const chat = conversations.add({ threadId: null, projectId: 1, forStep: false }, (threadId) => {
      chatThread = threadId;
      const made = harness.db.prepare(`INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number)
        VALUES (?, 1, 'local', 'claude', 'h', ?, 'default', 1)`).run(threadId, fixture.project);
      return { id: Number(made.lastInsertRowid) };
    });
    await created(fixed({ threadId: chatThread }));
    conversations.archiveOne(chat.id, () => {
      harness.db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = ?").run(chat.id);
    });
    expect(threads.find(chatThread)!.archivedAt).toBeNull();
  });

  it('refuses settings by field, and makes no thread for them', async () => {
    const before = threadCount();
    const shape = async (body: AutomationCreate) => (await post(body)).json().issues.map((issue: { path: string }) => issue.path);
    const schedule = { kind: 'schedule', days: 'daily', times: ['09:00'], timeZone: 'Asia/Tokyo' };
    expect(await shape(fixed({ trigger: { ...schedule, times: ['01:00', '02:00', '03:00', '04:00', '05:00'] } }))).toEqual(['body.trigger.times']);
    expect(await shape(fixed({ trigger: { ...schedule, days: [] } }))).toEqual(['body.trigger.days']);
    const refused = async (body: AutomationCreate) => (await post(body)).json().fields?.map((found: { field: string; code: string }) => [found.field, found.code]);
    expect(await refused(fixed({ trigger: { ...schedule, timeZone: 'Asia/Nowhere' } }))).toEqual([['trigger.timeZone', 'unknown_time_zone']]);
    expect(await refused(fixed({ workflow: 'none' }))).toEqual([['workflow', 'workflow_not_found']]);
    expect(await refused(fixed({ workflow: 'many' }))).toEqual([['workflow', 'workflow_many_targets']]);
    expect(await refused(fixed({ workflow: 'part' }))).toEqual([['workflow', 'workflow_not_standalone']]);
    // `flow` can be started by hand only.
    expect(await refused(fixed({ workflow: 'flow' }))).toEqual([['trigger.kind', 'trigger_not_allowed']]);
    expect(await refused(fixed({ trigger: { kind: 'issue' } }))).toEqual([['target.kind', 'target_needs_issues']]);
    expect(await refused(fixed({ baseBranch: '-x' }))).toEqual([['baseBranch', 'invalid_branch']]);
    expect(await refused(issues(['ready'], { target: { kind: 'issues', repositoryId: 999, labels: ['a'], allowedAuthors: [] } })))
      .toEqual([['target.repositoryId', 'repository_not_found']]);
    expect([count(), threadCount()]).toEqual([0, before]);
  });

  it('takes every issue of a repository known to be private only', async () => {
    await created(issues([]));
    isPublic.mockResolvedValue(true);
    expect((await post(issues([]))).json().fields).toMatchObject([{ field: 'target.labels', code: 'public_repository_needs_label' }]);
    isPublic.mockRejectedValue(new Error('GitHub API 404'));
    // Not read is refused as that, not as public.
    expect((await post(issues([]))).json().fields).toMatchObject([{ code: 'repository_unreadable' }]);
    await created(issues(['ready']));
  });

  it('replaces the settings for the current revision only, and takes back an approval', async () => {
    const automation = await created();
    harness.db.prepare("UPDATE automations SET approved_fingerprint = 'f', enabled = 1").run();
    const put = (body: object) => app.inject({ method: 'PUT', url: `/api/automations/${automation.id}`, payload: body });
    const first = await put(updateBody(automation, { name: 'First' }));
    expect(first.json()).toMatchObject({ name: 'First', rev: 2, enabled: false });
    expect(harness.db.prepare('SELECT approved_fingerprint FROM automations').pluck().get()).toBeNull();
    const second = await put(updateBody(automation, { name: 'Second' }));
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ code: 'rev_conflict', automation: { name: 'First', rev: 2 } });
  });

  it('deletes the automation without its thread, and turns on only what was shown', async () => {
    const automation = await created();
    const watching = await created(issues(['ready']));
    const enable = await app.inject({ method: 'POST', url: `/api/automations/${watching.id}/enable`, payload: { fingerprint: 'a'.repeat(64) } });
    expect(enable.statusCode).toBe(409);
    expect(enable.json()).toMatchObject({ code: 'settings_changed' });
    expect((await app.inject({ method: 'DELETE', url: `/api/automations/${automation.id}` })).statusCode).toBe(200);
    expect((await app.inject(`/api/automations/${automation.id}`)).statusCode).toBe(404);
    expect(threads.find(automation.threadId)).not.toBeNull();
    expect(recorded.map((entry) => entry.event)).toEqual(['automation.created', 'automation.created', 'automation.deleted']);
  });

  it('shows what would run, with a fingerprint that a run of a new subthread would have too', async () => {
    const automation = await created();
    const preview = await previewOf(automation.id);
    expect(preview.problems).toEqual([]);
    expect(preview.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(preview.steps.map((step) => [step.id, step.skill])).toEqual([['plan', 'plan-skill']]);
    expect(preview.target).toMatchObject({ serverName: 'local', baseBranch: 'main', workBranch: null });

    const child = threads.create({ title: 'Nightly 1', projectId: 1, parentId: automation.threadId }).id;
    const task = new SqliteTaskRepository(harness.db, null as never).findThreadTask(child)!;
    const described = await describeRun(task, { workflow: 'auto', defaultProfile: 'std', request: 'Another text' }, sources);
    expect(hashAutomationSettings(described.snapshot!, {
      trigger: automation.trigger, target: automation.target, maxParallel: automation.maxParallel, issueRepository: null,
    })).toBe(preview.fingerprint);
  });

  it('changes the fingerprint with the skill, the project\'s instructions and the settings', async () => {
    const automation = await created();
    const seen = new Set([(await previewOf(automation.id)).fingerprint]);
    writeSkill('plan-skill', 'Something else');
    sidekickLoader.invalidateCache();
    seen.add((await previewOf(automation.id)).fingerprint);
    harness.db.prepare("UPDATE projects SET sidekick_prompt = 'more' WHERE id = 1").run();
    seen.add((await previewOf(automation.id)).fingerprint);
    await app.inject({ method: 'PUT', url: `/api/automations/${automation.id}`, payload: updateBody(automation, { maxParallel: 3 }) });
    seen.add((await previewOf(automation.id)).fingerprint);
    expect(seen.size).toBe(4);
    expect(seen.has(null)).toBe(false);
  });

  it('returns what the fingerprint is made of, without the values of secrets and extra arguments', async () => {
    const automation = await created();
    harness.db.prepare("UPDATE projects SET sidekick_prompt = 'Keep it short' WHERE id = 1").run();
    harness.db.prepare("UPDATE project_servers SET branch = 'main' WHERE project_id = 1").run();
    secrets = ['DEPLOY_KEY'];
    const preview = await previewOf(automation.id);
    expect(preview.contents).toMatchObject({
      workflow: { name: 'auto', layer: 'builtin' },
      steps: [{ id: 'plan', skill: 'plan-skill' }],
      skills: [{ name: 'plan-skill', body: expect.stringContaining('{{task.description}}'), files: [] }],
      profiles: [{ name: 'std', extraArgsCount: 0 }],
      projectInstructions: 'Keep it short',
      secretNames: ['DEPLOY_KEY'],
      server: { name: 'local', branch: 'main' },
      repository: { owner: 'owner', tokenSummary: 'no_token' },
    });
  });

  it('refuses the labels GitLab reads as no label or any label, and labels nothing is seen of', async () => {
    const refused = async (labels: string[]) => (await post(issues(labels))).json().fields?.map((found: { code: string }) => found.code);
    expect(await refused(['\u200B\u2800'])).toEqual(['invisible_label']);
    await created(issues(['None']));
    harness.db.prepare("UPDATE project_repositories SET provider = 'gitlab' WHERE id = ?").run(repositoryId);
    for (const label of ['None', 'none', 'ANY']) expect(await refused(['ready', label])).toEqual(['reserved_label']);
    expect(await refused(['\u3164'])).toEqual(['invisible_label']);
    await created(issues(['none-of-these']));
  });

  it('refuses to run a workflow that became a batch of sub-threads, or one other workflows run', async () => {
    const automation = await created();
    fs.writeFileSync(workflowFile('auto'), fs.readFileSync(workflowFile('many'), 'utf8')
      .replace('name = "many"', 'name = "auto"').replace('workflow = "auto"', 'workflow = "part"'));
    const batch = await previewOf(automation.id);
    expect([codes(batch), batch.fingerprint]).toEqual([expect.arrayContaining(['workflow_many_targets', 'items_required']), null]);
    fs.writeFileSync(workflowFile('auto'), AUTO.replace('name = "auto"', 'name = "auto"\nstandalone = false'));
    const part = await previewOf(automation.id);
    expect([codes(part), part.fingerprint]).toEqual([['workflow_not_standalone'], null]);
  });

  it('keeps what lost its workflow, profile or server readable, and says why it would not run', async () => {
    const automation = await created(fixed({ serverName: 'nowhere' }));
    expect(codes(await previewOf(automation.id))).toContain('server_not_found');
    harness.db.prepare("UPDATE automations SET server_name = NULL, default_profile = 'gone'").run();
    const noProfile = await previewOf(automation.id);
    expect([codes(noProfile), noProfile.fingerprint]).toEqual([['profile_not_found'], null]);
    fs.rmSync(workflowFile('auto'));
    const noWorkflow = await previewOf(automation.id);
    expect([codes(noWorkflow), noWorkflow.fingerprint]).toEqual([['workflow_not_found'], null]);
    expect((await app.inject(`/api/automations/${automation.id}`)).statusCode).toBe(200);
  });

  it('says why the folder gives no worktree, and that the thread is archived', async () => {
    const automation = await created(fixed({ baseBranch: 'no-such-branch' }));
    expect(codes(await previewOf(automation.id))).toContain('no_base_branch');
    harness.db.prepare('UPDATE automations SET base_branch = NULL').run();
    harness.db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(automation.threadId);
    expect(codes(await previewOf(automation.id))).toEqual(['thread_archived']);
    harness.db.prepare('UPDATE tasks SET archived_at = NULL').run();
    // Moved aside, not removed: git's files are read-only on Windows.
    fs.renameSync(path.join(fixture.project, '.git'), path.join(fixture.root, 'git-away'));
    const gone = await previewOf(automation.id);
    expect([codes(gone), gone.fingerprint]).toEqual([['not_a_repository'], null]);
    fs.renameSync(path.join(fixture.root, 'git-away'), path.join(fixture.project, '.git'));
  });

  it('shows the repository whose issues are read, and looks again at whether it is public', async () => {
    const automation = await created(issues([]));
    // What an issue says is from outside, which a server takes only when told to.
    expect(codes(await previewOf(automation.id))).toEqual(['input_policy_deny']);
    harness.db.prepare("UPDATE project_servers SET input_policy = 'allow' WHERE project_id = 1").run();
    const preview = await previewOf(automation.id);
    expect(preview.problems).toEqual([]);
    expect(preview.issueRepository).toMatchObject({ owner: 'owner', repoName: 'repo' });
    isPublic.mockResolvedValue(true);
    expect(codes(await previewOf(automation.id))).toEqual(['public_repository_needs_label']);
  });

  it('says the next three times of a schedule across a clock change, and refuses a zone there is not', async () => {
    const nextRuns = (body: object) => app.inject({ method: 'POST', url: '/api/automations/next-runs', payload: body });
    const trigger = { kind: 'schedule', days: 'daily', times: ['02:30'], timeZone: 'America/New_York' };
    const { times } = (await nextRuns(trigger)).json() as { times: string[] };
    expect(times).toHaveLength(3);
    expect(times.map((time) => Date.parse(time))).toEqual([...times].map((time) => Date.parse(time)).sort((a, b) => a - b));
    expect((await nextRuns({ ...trigger, timeZone: 'Asia/Nowhere' })).json()).toMatchObject({ code: 'unknown_time_zone' });
  });

  it('says whether a repository of the project is public, and nothing when it cannot be read', async () => {
    const check = (projectId: number, id: number) => app.inject({ method: 'GET', url: `/api/automations/repository-check?projectId=${projectId}&repositoryId=${id}` });
    expect((await check(1, repositoryId)).json()).toEqual({ public: false });
    isPublic.mockResolvedValue(true);
    expect((await check(1, repositoryId)).json()).toEqual({ public: true });
    isPublic.mockRejectedValue(new Error('GitHub API 404'));
    expect((await check(1, repositoryId)).json()).toEqual({ public: null });
    expect((await check(2, repositoryId)).statusCode).toBe(404);
    expect((await check(1, 999)).json()).toMatchObject({ code: 'repository_not_found' });
  });

  it('is for operators only', async () => {
    const automation = await created();
    const routes = [
      ['GET', '/api/automations'], ['POST', '/api/automations'], ['GET', `/api/automations/${automation.id}`],
      ['POST', '/api/automations/next-runs'], ['GET', `/api/automations/repository-check?projectId=1&repositoryId=${repositoryId}`],
      ['PUT', `/api/automations/${automation.id}`], ['DELETE', `/api/automations/${automation.id}`],
      ['POST', `/api/automations/${automation.id}/preview`], ['POST', `/api/automations/${automation.id}/enable`],
      ['POST', `/api/automations/${automation.id}/disable`],
      ['POST', `/api/automations/${automation.id}/trial/preview`], ['POST', `/api/automations/${automation.id}/trial`],
      ['GET', `/api/automations/${automation.id}/fires`], ['POST', `/api/automations/${automation.id}/fires/1/cancel`],
    ] as const;
    for (const principal of [{ class: 'client', id: 1, scope: 'read' }, { class: 'task', id: 1 }, { class: 'session', id: 1 }]) {
      for (const [method, url] of routes) {
        const answered = await app.inject({ method, url, headers: { 'x-principal': JSON.stringify(principal) } });
        expect([principal.class, method, url, answered.statusCode]).toEqual([principal.class, method, url, 403]);
      }
    }
    expect(count()).toBe(1);
  });
});
