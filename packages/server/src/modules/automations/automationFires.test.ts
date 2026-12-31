// One run of an automation over the hub's own parts: started, cancelled, cut off at each write and taken up again.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AutomationFireView, AutomationTrialPreview } from '@azito/contract';
import { projectFolderRefusal } from '../../app/projectFolderRefusal';
import {
  attach, execution, fixture, gate, handedOver, harness, profiles, release, report, runCount, runs, setUp, starter, statusOf, tearDown, threads,
  whileResourcesAreMeasured, writeSkill,
} from '../../app/testing/workflowStartHarness';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import { SqliteProjectRepository } from '../projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../projects/SqliteProjectServerRepository';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { StartLocationPolicy } from '../sessions/StartLocationPolicy';
import { until } from '../sessions/testing/sessionHarness';
import { SidekickPackageLoader } from '../sidekicks/SidekickPackageLoader';
import { EXECUTION_ROUTES } from '../system/generation/executionGate';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { WorkflowRunError } from '../workflows/start/WorkflowRunStarter';
import { WorkflowLoader } from '../workflows/WorkflowLoader';
import { AutomationPreview } from './AutomationPreview';
import { AutomationService } from './AutomationService';
import { AutomationTrial } from './AutomationTrial';
import automationRoutes from './routes';
import { SqliteAutomationRepository } from './SqliteAutomationRepository';
import { fireParts, newWorld, type FireWorld } from './testing/fireParts';

const AUTO = `
name = "auto"
label = "Auto"

[input]
kind = "request"
label = "request"
required = true

[trigger]
allow = ["now", "schedule"]
default = "now"
events = []

[run]
each = "subthread"
max_parallel = 2

[[steps]]
id = "plan"
skill = "plan-skill"
`;

const REQUEST = 'Look for stale files';

let app: FastifyInstance;
let world: FireWorld;
let parts: ReturnType<typeof fireParts>;
let service: AutomationService;
let trial: AutomationTrial;
let audited: unknown[];
let automationId: number;
let parentId: number;

/** The automation's parts over the harness as it is now: called again after a restart of the hub. */
async function build(): Promise<void> {
  const { db } = harness;
  const projectRepo = new SqliteProjectRepository(db, new SqliteWindowRepository(db));
  const projectServerRepo = new SqliteProjectServerRepository(db);
  const worktreeServiceFactory = new WorktreeServiceFactory();
  const workflowLoader = new WorkflowLoader({ builtin: path.join(fixture.root, 'workflows'), global: path.join(fixture.root, 'user-workflows') });
  const sidekickLoader = new SidekickPackageLoader(path.join(fixture.root, 'skills'), path.join(fixture.root, 'user-skills'));
  const gitProvider = { isPublicRepository: async () => false };
  const auditLog = { record: (entry: unknown) => audited.push(entry) };
  const repo = new SqliteAutomationRepository(db);
  const sources = {
    repo, threads, runs, projectRepo, projectServerRepo, serverRepo: harness.serverRepo, projectSecretRepo: { findByProject: () => [] },
    folderRefusal: projectFolderRefusal(new StartLocationPolicy({
      serverRepo: harness.serverRepo, projectServerRepo, transportFactory: harness.transportFactory, worktreeServiceFactory,
    }), new SqliteSessionRepository(db)),
    transportFactory: harness.transportFactory, worktreeServiceFactory, workflowLoader, profiles, sidekickLoader, gitProvider, auditLog,
  };
  parts = fireParts(world);
  service = new AutomationService({
    repo, fires: parts.fires, runner: parts.runner, threads, gate, projectRepo, workflowLoader, gitProvider, auditLog,
    notificationBus: { emit: () => undefined },
  });
  trial = new AutomationTrial({ ...sources, fires: parts.fires, runner: parts.runner, gate, now: () => world.now });
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = OPERATOR_PRINCIPAL; });
  await app.register(automationRoutes, { service, preview: new AutomationPreview(sources), trial });
}

/** A hub that stops and is started again on the same database. */
async function restart(): Promise<void> {
  parts.runner.close();
  execution.close();
  await app.close();
  attach();
  await build();
  await execution.recover();
  await parts.runner.recover();
}

beforeEach(async () => {
  await setUp();
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'auto.toml'), AUTO);
  world = newWorld();
  audited = [];
  await build();
  const made = await service.create({
    projectId: 1, name: 'Nightly', workflow: 'auto', defaultProfile: 'std',
    trigger: { kind: 'schedule', days: 'daily', times: ['09:00'], timeZone: 'Asia/Tokyo' }, target: { kind: 'fixed', request: REQUEST },
  }, OPERATOR_PRINCIPAL);
  automationId = made.id;
  parentId = made.threadId;
});

afterEach(async () => {
  parts.runner.close();
  await app.close();
  await tearDown();
});

const shown = async (request?: string): Promise<AutomationTrialPreview> => {
  const answered = await app.inject({ method: 'POST', url: `/api/automations/${automationId}/trial/preview`, payload: { request } });
  return answered.json() as AutomationTrialPreview;
};
const send = (payload: object) => app.inject({ method: 'POST', url: `/api/automations/${automationId}/trial`, payload });
const asking = async (requestId: string = randomUUID()) => ({ fingerprint: (await shown()).fingerprint!, requestId });
const tried = async (): Promise<AutomationFireView> => {
  const answered = await send(await asking());
  expect(answered.statusCode, answered.body).toBe(201);
  return answered.json().fire as AutomationFireView;
};
const fireOf = (id: number) => parts.fires.find(id)!;
const only = () => {
  const [fire, ...more] = parts.fires.page(automationId, 10, null);
  expect(more).toEqual([]);
  return fire;
};
const cancel = (fireId: number) => app.inject({ method: 'POST', url: `/api/automations/${automationId}/fires/${fireId}/cancel` });
const remove = (query = '') => app.inject({ method: 'DELETE', url: `/api/automations/${automationId}${query}` });
const archive = (threadId: number) => parts.threadArchive.archive(threadId, OPERATOR_PRINCIPAL, { endConversations: true });
const noRoom = () => whileResourcesAreMeasured(() => {
  throw new ResourceExhaustedError('local', { ok: false, memAvailablePercent: 1, memAvailablePercentMin: 10, loadPerCore: 0, loadPerCoreMax: 2, reasons: [], skipped: null });
});
const room = () => whileResourcesAreMeasured(() => undefined);

async function finish(runId: number): Promise<void> {
  report(await handedOver(runId, 'plan'));
  release('plan');
}

describe('a fire of an automation', { timeout: 180_000 }, () => {
  it('runs what was shown once in a new subthread, however often it is asked, and ends with its run', async () => {
    const preview = await shown();
    expect(preview).toMatchObject({ number: 1, problems: [], fingerprint: expect.any(String) });
    const body = { fingerprint: preview.fingerprint!, requestId: randomUUID() };
    const [first, second] = await Promise.all([send(body), send(body)]);
    const fire = first.json().fire as AutomationFireView;
    expect(second.json().fire.id).toBe(fire.id);
    expect(fire).toMatchObject({ number: 1, kind: 'trial', state: 'started', reason: null });
    expect(threads.find(fire.childThreadId!)).toMatchObject({ title: 'Nightly #1', parentId, projectId: 1 });
    expect(runCount(fire.childThreadId!)).toBe(1);
    expect((await send({ ...body, request: 'Something else' })).json()).toMatchObject({ code: 'id_reused' });
    expect((await app.inject({ method: 'POST', url: `/api/automations/${automationId}/fires/${fire.id + 1}/cancel` })).json())
      .toMatchObject({ code: 'fire_not_found' });

    // Settings changed while it runs do not reach it.
    await service.update(automationId, {
      name: 'Renamed', workflow: 'auto', defaultProfile: 'std', serverName: null, baseBranch: null, maxParallel: 1, rev: 1,
      trigger: { kind: 'schedule', days: 'daily', times: ['10:00'], timeZone: 'Asia/Tokyo' }, target: { kind: 'fixed', request: 'Other' },
    }, OPERATOR_PRINCIPAL);
    await finish(fire.runId!);
    await until(() => fireOf(fire.id).state === 'ended', 'the fire to end', 60_000);
    expect(fireOf(fire.id)).toMatchObject({ outcome: 'completed', reason: null });
    expect(harness.db.prepare('SELECT approved_fingerprint AS approved, enabled, failures FROM automations').get())
      .toEqual({ approved: null, enabled: 0, failures: 0 });
    expect(harness.db.prepare('SELECT COUNT(*) FROM automation_seen').pluck().get()).toBe(0);
    expect(JSON.stringify(audited)).not.toContain(REQUEST);
  });

  it('starts nothing when what would run changed, and refuses more than it takes at once', async () => {
    const body = await asking();
    writeSkill('plan-skill', 'another thing {{task.description}}');
    const answered = await send(body);
    expect(answered.json()).toMatchObject({ code: 'workflow_changed', preview: { fingerprint: expect.any(String) } });
    expect(parts.fires.page(automationId, 10, null)).toEqual([]);

    writeSkill('plan-skill', `hold:${path.join(fixture.root, 'plan')} {{task.description}}`);
    harness.db.prepare('UPDATE automations SET max_parallel = 1').run();
    await tried();
    expect((await send(await asking())).json()).toMatchObject({ code: 'automation_busy' });
    expect(EXECUTION_ROUTES['POST /api/automations/:id/trial']({})).toBe(true);
  });

  it.each([
    ['its record was written', () => vi.spyOn(parts.runner, 'advance').mockImplementation(async () => { parts.runner.close(); throw new Error('cut'); })],
    ['its thread was made', () => vi.spyOn(starter, 'startFromSnapshot').mockImplementation(async () => { parts.runner.close(); throw new Error('cut'); })],
    ['its run was made', () => {
      const real = starter.startFromSnapshot.bind(starter);
      vi.spyOn(starter, 'startFromSnapshot').mockImplementation(async (...args) => {
        // The old hub's own work on the step is over before the restart: a real one ends with its process.
        await handedOver((await real(...args)).id, 'plan');
        parts.runner.close();
        throw new Error('cut');
      });
    }],
  ])('runs once when the hub goes away right after %s', async (_name, cut) => {
    const body = await asking();
    cut();
    await send(body);
    expect(only().state).toBe('reserved');
    vi.restoreAllMocks();
    await restart();
    const fire = only();
    expect(fire.state).toBe('started');
    expect(runCount(fire.childThreadId!)).toBe(1);
    expect(threads.list({ parentId })).toHaveLength(1);
    await finish(fire.runId!);
    await until(() => fireOf(fire.id).state === 'ended', 'the fire to end', 60_000);
    expect(runCount(fire.childThreadId!)).toBe(1);
  });

  it('never starts what was cancelled before the restart, and puts away its empty thread', async () => {
    noRoom();
    const fire = await tried();
    parts.fires.requestCancel(fire.id);
    room();
    await restart();
    expect(fireOf(fire.id)).toMatchObject({ state: 'cancelled', reason: 'cancelled_by_user' });
    expect(runCount(fire.childThreadId!)).toBe(0);
    expect(threads.find(fire.childThreadId!)!.archivedAt).not.toBeNull();
  });

  it('waits for room, keeps the reason, and starts once there is some', async () => {
    noRoom();
    const fire = await tried();
    expect(fire).toMatchObject({ state: 'reserved', reason: 'insufficient_resources' });
    expect((await send(await asking())).statusCode).toBe(201);
    expect(parts.runner.atWork(automationId)).toHaveLength(2);
    await cancel(fire.id + 1);
    room();
    await parts.runner.recover();
    expect(fireOf(fire.id)).toMatchObject({ state: 'started', reason: null });
    expect(fireOf(fire.id + 1).state).toBe('cancelled');
  });

  it('gives up after ten minutes without room, says so, and puts the thread away unless someone wrote in it', async () => {
    noRoom();
    const fire = await tried();
    const other = await tried();
    harness.db.prepare(`INSERT INTO thread_notes (thread_id, body, version, updated_by_kind, updated_at)
      VALUES (?, 'mine', 1, 'operator', datetime('now'))`).run(other.childThreadId);
    world.now += 9 * 60_000;
    await parts.runner.recover();
    expect(fireOf(fire.id).state).toBe('reserved');
    world.now += 2 * 60_000;
    await parts.runner.recover();
    expect(fireOf(fire.id)).toMatchObject({ state: 'failed', reason: 'resources_timeout' });
    expect(world.announced).toEqual([[fire.childThreadId, 'failed'], [other.childThreadId, 'failed']]);
    expect(threads.find(fire.childThreadId!)!.archivedAt).not.toBeNull();
    expect(threads.find(other.childThreadId!)!.archivedAt).toBeNull();
  });

  it('starts nothing while an upgrade is not confirmed', async () => {
    noRoom();
    const fire = await tried();
    room();
    world.blocked = true;
    await restart();
    expect(fireOf(fire.id).state).toBe('reserved');
    expect(runCount(fire.childThreadId!)).toBe(0);
    world.blocked = false;
    await parts.runner.recover();
    expect(fireOf(fire.id).state).toBe('started');
  });

  it('keeps the code of why a start was refused', async () => {
    const body = await asking();
    vi.spyOn(starter, 'startFromSnapshot').mockRejectedValueOnce(new WorkflowRunError(409, 'base_commit_missing', 'gone'));
    const fire = (await send(body)).json().fire as AutomationFireView;
    expect(fire).toMatchObject({ state: 'failed', reason: 'base_commit_missing', reasonDetail: 'gone' });
    expect(threads.find(fire.childThreadId!)!.archivedAt).not.toBeNull();
  });

  it('cancels a run once it is seen to have stopped, and says who stopped it', async () => {
    const fire = await tried();
    vi.spyOn(starter, 'stop').mockRejectedValueOnce(new WorkflowRunError(409, 'steps_still_running', 'still'));
    const refused = await cancel(fire.id);
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'steps_still_running']);
    expect(fireOf(fire.id).cancelRequested).toBe(true);
    const answered = await cancel(fire.id);
    expect(answered.json().fire).toMatchObject({ state: 'ended', outcome: 'stopped', reason: 'stopped_by_user' });
    expect(parts.runner.atWork(automationId)).toEqual([]);
  });

  it('cancels a start that is under way only after the run it makes', async () => {
    const body = await asking();
    const real = starter.startFromSnapshot.bind(starter);
    let cancelled: ReturnType<typeof cancel> | undefined;
    vi.spyOn(starter, 'startFromSnapshot').mockImplementation(async (...args) => {
      cancelled = cancel(only().id);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(only()).toMatchObject({ state: 'reserved', cancelRequested: false });
      return real(...args);
    });
    expect((await send(body)).statusCode).toBe(201);
    expect((await cancelled!).json().fire).toMatchObject({ state: 'ended', outcome: 'stopped', reason: 'stopped_by_user' });
  });

  it('ends as stopped when its automation\'s thread is put away, and does not start what had not', async () => {
    const running = await tried();
    noRoom();
    const waiting = await tried();
    await archive(parentId);
    room();
    await restart();
    expect(fireOf(running.id)).toMatchObject({ state: 'ended', outcome: 'stopped', reason: 'stopped_by_user' });
    expect(fireOf(waiting.id)).toMatchObject({ state: 'cancelled', reason: 'thread_archived' });
    await parts.threadArchive.unarchive(parentId);
    await parts.runner.recover();
    expect(fireOf(waiting.id).state).toBe('cancelled');
    expect(runCount(waiting.childThreadId!)).toBe(0);
  });

  it('looks at its own run only, and fails when that run is gone', async () => {
    const fire = await tried();
    await starter.stop(fire.childThreadId!, fire.runId!);
    await until(() => fireOf(fire.id).state === 'ended', 'the fire to end', 30_000);
    const next = await tried();
    harness.db.prepare('DELETE FROM tasks WHERE id = ?').run(next.childThreadId);
    await parts.runner.recover();
    expect(fireOf(next.id)).toMatchObject({ state: 'failed', reason: 'run_gone' });
  });

  it('does not take a run someone else started in its thread', async () => {
    noRoom();
    const fire = await tried();
    room();
    runs.start(fire.childThreadId!, { unitId: null, serverName: 'local' });
    harness.db.prepare("UPDATE runs SET status = 'running' WHERE task_id = ?").run(fire.childThreadId);
    await parts.runner.recover();
    expect(fireOf(fire.id)).toMatchObject({ state: 'failed', reason: 'run_active', runId: null });
    expect(threads.find(fire.childThreadId!)!.archivedAt).toBeNull();
  });

  it('stays started while its run waits for a person', async () => {
    fs.writeFileSync(path.join(fixture.root, 'workflows', 'auto.toml'), `${AUTO}confirm = true\n`);
    const fire = await tried();
    report(await handedOver(fire.runId!, 'plan'));
    release('plan');
    await until(() => statusOf(fire.runId!) === 'phase_review', 'the confirmation', 60_000);
    await parts.runner.recover();
    expect(fireOf(fire.id).state).toBe('started');
    expect(parts.runner.atWork(automationId)).toHaveLength(1);
  });

  it('asks what becomes of the fires at work when the automation is deleted', async () => {
    const fire = await tried();
    const refused = await remove();
    expect(refused.json()).toMatchObject({ code: 'automation_has_running', fires: [{ id: fire.id }] });
    expect((await remove('?running=stop')).statusCode).toBe(200);
    expect(threads.find(fire.childThreadId!)).not.toBeNull();
    expect(runs.list(fire.childThreadId!)[0].status).toBe('failed');
  });

  it('keeps a run going when told to, and starts nothing that had no run', async () => {
    const running = await tried();
    noRoom();
    const waiting = await tried();
    expect((await remove('?running=keep')).statusCode).toBe(200);
    room();
    await restart();
    expect(runs.list(running.childThreadId!)[0].status).toBe('running');
    expect(runCount(waiting.childThreadId!)).toBe(0);
    expect(threads.find(waiting.childThreadId!)!.archivedAt).not.toBeNull();
  });

  it('starts nothing for an automation deleted while its start was waiting', async () => {
    const body = await asking();
    const [deleted, started] = await Promise.all([remove(), send(body)]);
    expect([deleted.statusCode, started.statusCode]).toEqual([200, 404]);
    expect(threads.list({ parentId })).toEqual([]);
  });

  it('lists the fires newest first, a page at a time', async () => {
    noRoom();
    const first = await tried();
    const second = await tried();
    const page = (await app.inject(`/api/automations/${automationId}/fires?limit=1`)).json();
    expect(page).toMatchObject({ fires: [{ id: second.id, number: 2 }], nextBefore: second.id });
    const rest = (await app.inject(`/api/automations/${automationId}/fires?limit=1&before=${page.nextBefore}`)).json();
    expect(rest).toMatchObject({ fires: [{ id: first.id }], nextBefore: null });
  });
});
