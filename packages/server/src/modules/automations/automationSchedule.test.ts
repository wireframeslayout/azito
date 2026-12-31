// Automations turned on, over the hub's own parts, with the clock moved by hand.
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationPreviewView } from '@azito/contract';
import {
  execution, fixture, handedOver, harness, release, report, runCount, setUp, starter, statusOf, tearDown, threads,
  whileResourcesAreMeasured, writeSkill,
} from '../../app/testing/workflowStartHarness';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import { until } from '../sessions/testing/sessionHarness';
import { buildAutomationHub, restartAutomationHub, type AutomationHub } from './testing/automationHub';
import { newWorld, type FireWorld } from './testing/fireParts';

const prompts = vi.hoisted(() => ({ review: 'Look twice' }));
vi.mock('../prompt/PromptModuleLoader', () => ({ loadPromptModules: () => ({ reviewPerspectives: prompts.review }) }));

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

const DAY = 24 * 60 * 60_000;
/** 09:00 on Thursday 2026-01-01 in Tokyo: the automation is turned on then, and its first time is a day later. */
const START = Date.parse('2026-01-01T00:00:00Z');

let hub: AutomationHub;
let world: FireWorld;
let automationId: number;
let parentId: number;

const workflowFile = () => path.join(fixture.root, 'workflows', 'auto.toml');
const skill = () => writeSkill('plan-skill', `hold:${path.join(fixture.root, 'plan')} {{module.reviewPerspectives}} {{task.description}}`);

const automation = (more: Record<string, unknown> = {}) => ({
  projectId: 1, name: 'Nightly', workflow: 'auto', defaultProfile: 'std', maxParallel: 2,
  trigger: { kind: 'schedule' as const, days: 'daily' as const, times: ['09:00'], timeZone: 'Asia/Tokyo' },
  target: { kind: 'fixed' as const, request: 'Look for stale files' }, ...more,
});

beforeEach(async () => {
  prompts.review = 'Look twice';
  await setUp();
  fs.writeFileSync(workflowFile(), AUTO);
  skill();
  world = newWorld();
  hub = await buildAutomationHub(world);
  const made = await hub.service.create(automation(), OPERATOR_PRINCIPAL);
  automationId = made.id;
  parentId = made.threadId;
});

afterEach(async () => {
  hub.parts.schedule.close();
  hub.parts.runner.close();
  await hub.app.close();
  await tearDown();
});

const post = (url: string, payload?: object, id: number = automationId) => (
  hub.app.inject({ method: 'POST', url: `/api/automations/${id}${url}`, payload })
);
const preview = async (): Promise<AutomationPreviewView> => (await post('/preview')).json();
async function enable(id: number = automationId): Promise<void> {
  const { fingerprint } = (await post('/preview', undefined, id)).json() as AutomationPreviewView;
  const answered = await post('/enable', { fingerprint }, id);
  expect(answered.statusCode, answered.body).toBe(200);
}
const fires = (id: number = automationId) => hub.parts.fires.page(id, 20, null).reverse();
const states = () => fires().map((fire) => [fire.state, fire.reason]);
const state = () => harness.db.prepare(
  'SELECT enabled, paused_reason AS paused, next_at AS nextAt, failures FROM automations WHERE id = ?',
).get(automationId) as { enabled: number; paused: string | null; nextAt: string | null; failures: number };
const tick = async (now: number): Promise<void> => {
  world.now = now;
  await hub.parts.schedule.look();
};
const paused = () => world.events.filter((event) => event.type === 'automation:paused');
const restart = async (): Promise<void> => { hub = await restartAutomationHub(world, hub); };

async function finish(runId: number): Promise<void> {
  report(await handedOver(runId, 'plan'));
  release('plan');
  await until(() => statusOf(runId) === 'review', 'the run to finish', 60_000);
}

describe('the clock of an automation', { timeout: 180_000 }, () => {
  it('runs a time once, however often it is looked at and however the clock is moved', async () => {
    await enable();
    expect(state()).toMatchObject({ enabled: 1, nextAt: '2026-01-02T00:00:00.000Z' });
    await tick(START + DAY - 1000);
    expect(fires()).toEqual([]);
    world.now = START + DAY;
    await Promise.all([hub.parts.schedule.look(), hub.parts.schedule.look()]);
    expect(states()).toEqual([['started', null]]);
    expect(fires()[0]).toMatchObject({ kind: 'due', dueAt: '2026-01-02T00:00:00.000Z', number: 1 });
    expect(threads.find(fires()[0].childThreadId!)).toMatchObject({ title: 'Nightly #1', parentId });
    expect(state().nextAt).toBe('2026-01-03T00:00:00.000Z');

    await tick(START + DAY - 60 * 60_000);
    expect(state().nextAt).toBe('2026-01-02T00:00:00.000Z');
    await tick(START + DAY);
    expect(fires()).toHaveLength(1);
    expect(state().nextAt).toBe('2026-01-03T00:00:00.000Z');
  });

  it('runs once when the clock is set a year ahead, and goes on from the clock once set back', async () => {
    await enable();
    await tick(START + 365 * DAY);
    expect(fires()).toHaveLength(1);
    await starter.stop(fires()[0].childThreadId!, fires()[0].runId!);
    await tick(START + DAY - 60_000);
    expect(state().nextAt).toBe('2026-01-02T00:00:00.000Z');
    await tick(START + DAY);
    expect(states().map(([is]) => is)).toEqual(['ended', 'started']);
  });

  it('runs the newest of the times the hub was away for, and only that', async () => {
    await enable();
    await tick(START + 3 * DAY + 60_000);
    expect(states()).toEqual([['started', null]]);
    expect(fires()[0].dueAt).toBe('2026-01-04T00:00:00.000Z');
    expect(state().nextAt).toBe('2026-01-05T00:00:00.000Z');
  });

  it('records that it was away when every time is more than a day old, and runs nothing', async () => {
    await hub.service.update(automationId, {
      ...automation({ trigger: { kind: 'schedule', days: [4], times: ['09:00'], timeZone: 'Asia/Tokyo' } }),
      serverName: null, baseBranch: null, rev: 1,
    }, OPERATOR_PRINCIPAL);
    await enable();
    await tick(START + 9 * DAY);
    expect(states()).toEqual([['skipped', 'hub_was_stopped']]);
    expect(fires()[0].childThreadId).toBeNull();
    expect(state()).toMatchObject({ enabled: 1, nextAt: '2026-01-15T00:00:00.000Z', failures: 0 });
    expect(world.changedThreads).toContain(parentId);
  });

  it('waits out an upgrade that is not confirmed, then runs the newest time only', async () => {
    await enable();
    world.blocked = true;
    await tick(START + 3 * DAY);
    expect(fires()).toEqual([]);
    world.blocked = false;
    await tick(START + 3 * DAY);
    expect(fires().map((fire) => fire.dueAt)).toEqual(['2026-01-04T00:00:00.000Z']);
  });

  it('cancels a fire with no run as soon as the settings are saved, and puts its thread away', async () => {
    await enable();
    whileResourcesAreMeasured(() => {
      throw new ResourceExhaustedError('local', { ok: false, memAvailablePercent: 1, memAvailablePercentMin: 10, loadPerCore: 0, loadPerCoreMax: 2, reasons: [], skipped: null });
    });
    await tick(START + DAY);
    expect(states()).toEqual([['reserved', 'insufficient_resources']]);
    const [fire] = fires();
    const { rev } = hub.service.get(automationId);
    await hub.service.update(automationId, { ...automation(), serverName: null, baseBranch: null, rev }, OPERATOR_PRINCIPAL);
    expect(states()).toEqual([['cancelled', 'settings_changed']]);
    expect(threads.find(fire.childThreadId!)!.archivedAt).not.toBeNull();
    whileResourcesAreMeasured(() => undefined);
  });

  it('does not make up for fires that were recorded and never looked at', async () => {
    await enable();
    const held = vi.spyOn(hub.parts.runner, 'recover').mockResolvedValue();
    await tick(START + DAY);
    await tick(START + 2 * DAY);
    held.mockRestore();
    await hub.parts.runner.recover();
    expect(states()).toEqual([['skipped', 'superseded'], ['started', null]]);
    await starter.stop(fires()[1].childThreadId!, fires()[1].runId!);

    const again = vi.spyOn(hub.parts.runner, 'recover').mockResolvedValue();
    await tick(START + 3 * DAY);
    again.mockRestore();
    world.now = START + 4 * DAY + 1;
    await hub.parts.runner.recover();
    expect(states()[2]).toEqual(['skipped', 'hub_was_stopped']);
    expect(fires()[2].childThreadId).toBeNull();
  });

  it('looks every 30 seconds after the look before, and stops when closed', async () => {
    hub.parts.schedule.start();
    hub.parts.schedule.start();
    expect(world.timers.map((timer) => timer.ms)).toEqual([30_000]);
    const [first] = world.timers.splice(0);
    first.work();
    expect(world.timers).toHaveLength(1);
    hub.parts.schedule.close();
    expect(world.timers).toEqual([]);
  });

  it('records the others on time while one automation\'s lock is held', async () => {
    const other = await hub.service.create(automation({ name: 'Other' }), OPERATOR_PRINCIPAL);
    await enable();
    await enable(other.id);
    let letGo!: () => void;
    const held = hub.parts.runner.locked(automationId, () => new Promise<void>((resolve) => { letGo = resolve; }));
    world.now = START + DAY;
    const first = hub.parts.schedule.look();
    await until(() => fires(other.id)[0]?.state === 'started', 'the other to start', 60_000);
    await starter.stop(fires(other.id)[0].childThreadId!, fires(other.id)[0].runId!);
    await tick(START + 2 * DAY);
    expect(fires(other.id)).toHaveLength(2);
    expect(fires()).toEqual([]);
    letGo();
    await Promise.all([held, first]);
    expect(fires()).toHaveLength(1);
  });

  it('records an automation\'s next time while a fire of another, taken up along with its own, is slow', async () => {
    const other = await hub.service.create(automation({ name: 'Other' }), OPERATOR_PRINCIPAL);
    await enable();
    await enable(other.id);
    // Both fires are recorded before either is looked at, so the first look takes up the two.
    const held = vi.spyOn(hub.parts.runner, 'recover').mockResolvedValue();
    await tick(START + DAY);
    held.mockRestore();
    let letGo!: () => void;
    const slow = new Promise<void>((resolve) => { letGo = resolve; });
    const real = starter.startFromSnapshot.bind(starter);
    vi.spyOn(starter, 'startFromSnapshot').mockImplementation(async (...args) => {
      if (args[1].snapshot.target.task.title.startsWith('Other')) await slow;
      return real(...args);
    });
    world.now = START + 2 * DAY;
    const first = hub.parts.schedule.look();
    await until(() => fires()[1]?.state === 'started', 'its own fire to start', 60_000);
    const second = hub.parts.schedule.look();
    world.now = START + 3 * DAY;
    const third = hub.parts.schedule.look();
    await until(() => fires().length === 3, 'the next time to be recorded', 30_000);
    letGo();
    await Promise.all([first, second, third]);
  });

  const answered = async (request: ReturnType<typeof post>): Promise<void> => {
    const { statusCode, body } = await request;
    expect(statusCode, body).toBe(200);
  };
  const edited = () => {
    const { projectId: _projectId, ...settings } = automation();
    return { ...settings, serverName: null, baseBranch: null, rev: 1 };
  };
  const acts = {
    'turned off': () => answered(post('/disable', {})),
    'changed': () => answered(hub.app.inject({ method: 'PUT', url: `/api/automations/${automationId}`, payload: edited() })),
    'deleted': () => answered(hub.app.inject({ method: 'DELETE', url: `/api/automations/${automationId}?running=keep` })),
    'put away with its thread': () => hub.parts.threadArchive.archive(parentId, OPERATOR_PRINCIPAL, { endConversations: true }),
  };
  const runsMade = () => harness.db.prepare("SELECT COUNT(*) FROM runs WHERE engine = 'steps'").pluck().get();

  it.each(Object.keys(acts) as Array<keyof typeof acts>)('records nothing for an automation %s before its time is looked at', async (what) => {
    await enable();
    await acts[what]();
    await tick(START + DAY);
    expect(fires()).toEqual([]);
    expect(runsMade()).toBe(0);
  });

  it.each(Object.keys(acts) as Array<keyof typeof acts>)('starts nothing for an automation %s after its fire was recorded', async (what) => {
    await enable();
    const held = vi.spyOn(hub.parts.runner, 'recover').mockResolvedValue();
    await tick(START + DAY);
    held.mockRestore();
    await acts[what]();
    await hub.parts.runner.recover();
    for (const fire of fires()) expect(fire).toMatchObject({ state: 'cancelled', runId: null });
    expect(runsMade()).toBe(0);
  });

  it.each(Object.keys(acts) as Array<keyof typeof acts>)('either runs a time with its record or not at all when %s at the same moment', async (what) => {
    await enable();
    world.now = START + DAY;
    await Promise.all([acts[what](), hub.parts.schedule.look()]);
    await hub.parts.runner.recover();
    // Deleting takes the record with the automation.
    if (what !== 'deleted') expect(runsMade()).toBe(fires().filter((fire) => fire.runId !== null).length);
  });

  it('takes the time again when the hub goes away before the record is written', async () => {
    await enable();
    vi.spyOn(hub.parts.fires, 'insertDue').mockImplementationOnce(() => { throw new Error('cut'); });
    await tick(START + DAY);
    expect(fires()).toEqual([]);
    expect(state().nextAt).toBe('2026-01-02T00:00:00.000Z');
    expect(harness.db.prepare('SELECT COUNT(*) FROM automation_seen').pluck().get()).toBe(0);
    await restart();
    await tick(START + DAY);
    expect(states()).toEqual([['started', null]]);
  });

  it.each([
    ['its record was written', () => vi.spyOn(hub.parts.runner, 'recover').mockImplementation(async () => { hub.parts.runner.close(); })],
    ['it was looked at', () => vi.spyOn(threads, 'create').mockImplementation(() => { hub.parts.runner.close(); throw new Error('cut'); })],
    ['its thread was made', () => vi.spyOn(starter, 'startFromSnapshot').mockImplementation(async () => { hub.parts.runner.close(); throw new Error('cut'); })],
    ['its run was made', () => {
      const real = starter.startFromSnapshot.bind(starter);
      return vi.spyOn(starter, 'startFromSnapshot').mockImplementation(async (...args) => {
        await handedOver((await real(...args)).id, 'plan');
        hub.parts.runner.close();
        throw new Error('cut');
      });
    }],
  ])('runs a time once when the hub goes away right after %s', async (_name, cut) => {
    await enable();
    cut();
    await tick(START + DAY);
    expect(states()).toEqual([['reserved', null]]);
    vi.restoreAllMocks();
    await restart();
    await tick(START + DAY);
    expect(states()).toEqual([['started', null]]);
    expect(runCount(fires()[0].childThreadId!)).toBe(1);
    expect(threads.list({ parentId })).toHaveLength(1);
  });

  it.each([
    ['the skill', () => { writeSkill('plan-skill', 'Something else {{module.reviewPerspectives}} {{task.description}}'); hub.sidekickLoader.invalidateCache(); }],
    ['a module', () => { prompts.review = 'Look once'; }],
    ['the instructions of the project', () => harness.db.prepare("UPDATE projects SET sidekick_prompt = 'more' WHERE id = 1").run()],
    ['the execution profile', () => harness.db.prepare("UPDATE execution_profiles SET model = 'another' WHERE name = 'std'").run()],
    ['the definition', () => fs.writeFileSync(workflowFile(), `${AUTO}confirm = true\n`)],
  ])('turns itself off, once, when %s changed since it was approved', async (_what, change) => {
    await enable();
    const approved = (await preview()).approved!;
    change();
    await tick(START + DAY);
    expect(states()).toEqual([['skipped', 'settings_changed']]);
    expect(state()).toEqual({ enabled: 0, paused: 'changed', nextAt: null, failures: 0 });
    expect(harness.db.prepare("SELECT COUNT(*) FROM runs WHERE engine = 'steps'").pluck().get()).toBe(0);
    expect(fires()[0].childThreadId).toBeNull();
    expect(paused()).toEqual([{ type: 'automation:paused', payload: { automationId, threadId: parentId, projectId: 1, reason: 'changed' } }]);
    expect(world.audited).toContainEqual(expect.objectContaining({ actorClass: 'runtime', event: 'automation.paused' }));
    expect((await preview()).approved).toEqual(approved);

    await tick(START + 2 * DAY);
    expect(fires()).toHaveLength(1);
    expect(paused()).toHaveLength(1);
  });

  it('leaves a run under way going when the settings changed', async () => {
    await enable();
    await tick(START + DAY);
    prompts.review = 'Look once';
    await tick(START + 2 * DAY);
    expect(states()).toEqual([['started', null], ['skipped', 'settings_changed']]);
    expect(statusOf(fires()[0].runId!)).toBe('running');
  });

  it('skips a time while a run waits for a person, and runs again after', async () => {
    fs.writeFileSync(workflowFile(), `${AUTO}confirm = true\n`);
    await enable();
    await tick(START + DAY);
    report(await handedOver(fires()[0].runId!, 'plan'));
    release('plan');
    await until(() => statusOf(fires()[0].runId!) === 'phase_review', 'the confirmation', 60_000);
    await tick(START + 2 * DAY);
    await tick(START + 3 * DAY);
    expect(states().slice(1)).toEqual([['skipped', 'waiting_for_person'], ['skipped', 'waiting_for_person']]);
    await starter.stop(fires()[0].childThreadId!, fires()[0].runId!);
    await tick(START + 4 * DAY);
    expect(states()[3]).toEqual(['started', null]);
    expect(state().failures).toBe(0);
  });

  it('skips a time while as many runs are at work as it takes at once', async () => {
    harness.db.prepare('UPDATE automations SET max_parallel = 1').run();
    await enable();
    await tick(START + DAY);
    await tick(START + 2 * DAY);
    expect(states()).toEqual([['started', null], ['skipped', 'busy']]);
    await finish(fires()[0].runId!);
    expect(state()).toMatchObject({ enabled: 1, failures: 0 });
  });
});

describe('failures in a row', { timeout: 180_000 }, () => {
  const fail = () => harness.db.prepare("UPDATE automations SET base_branch = 'gone'").run();
  const mend = () => harness.db.prepare('UPDATE automations SET base_branch = NULL').run();

  it('turns it off after the third, and says so once', async () => {
    await enable();
    fail();
    await tick(START + DAY);
    await tick(START + 2 * DAY);
    expect(state()).toMatchObject({ enabled: 1, failures: 2 });
    await tick(START + 3 * DAY);
    await tick(START + 4 * DAY);
    expect(states()).toEqual(Array(3).fill(['failed', 'no_base_branch']));
    expect(state()).toEqual({ enabled: 0, paused: 'failures', nextAt: null, failures: 3 });
    expect(paused()).toHaveLength(1);
  });

  it('starts over after a run that went through, which an end seen twice does not change', async () => {
    await enable();
    fail();
    await tick(START + DAY);
    mend();
    await tick(START + 2 * DAY);
    expect(state().failures).toBe(1);
    await finish(fires()[1].runId!);
    await until(() => fires()[1].state === 'ended', 'the fire to end', 60_000);
    expect(state().failures).toBe(0);
  });

  it('counts an end of the hub\'s own doing once, also when recovery sees it again', async () => {
    await enable();
    await tick(START + DAY);
    const [fire] = fires();
    await handedOver(fire.runId!, 'plan');
    hub.parts.runner.close();
    execution.close();
    harness.db.prepare("UPDATE run_steps SET state = 'failed', reason = 'agent_gone' WHERE run_id = ?").run(fire.runId);
    harness.db.prepare("UPDATE runs SET status = 'failed' WHERE id = ?").run(fire.runId);
    await restart();
    expect(fires()[0]).toMatchObject({ state: 'ended', reason: 'stopped_by_hub' });
    hub.parts.runner.runChanged({ taskId: fire.childThreadId!, runId: fire.runId! });
    await restart();
    expect(state().failures).toBe(1);
  });

  it('counts neither what a person stopped, what was skipped, what found no room nor a try', async () => {
    harness.db.prepare('UPDATE automations SET max_parallel = 1').run();
    await enable();
    await tick(START + DAY);
    await tick(START + 2 * DAY);
    await starter.stop(fires()[0].childThreadId!, fires()[0].runId!);
    whileResourcesAreMeasured(() => {
      throw new ResourceExhaustedError('local', { ok: false, memAvailablePercent: 1, memAvailablePercentMin: 10, loadPerCore: 0, loadPerCoreMax: 2, reasons: [], skipped: null });
    });
    await tick(START + 3 * DAY);
    world.now += 11 * 60_000;
    await hub.parts.runner.recover();
    expect(states().map(([, reason]) => reason)).toEqual(['stopped_by_user', 'busy', 'resources_timeout']);

    mend();
    fail();
    whileResourcesAreMeasured(() => undefined);
    const tried = (await post('/trial/preview', {})).json();
    expect(tried.fingerprint).toBeNull();
    expect(state()).toMatchObject({ enabled: 1, failures: 0 });
  });
});
