// What happens while a fire of the clock is being looked at, or while the room for its run is measured.
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationPreviewView } from '@azito/contract';
import {
  fixture, handedOver, harness, release, report, setUp, starter, statusOf, tearDown, threads, whileResourcesAreMeasured, writeSkill,
} from '../../app/testing/workflowStartHarness';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import { until } from '../sessions/testing/sessionHarness';
import { buildAutomationHub, type AutomationHub } from './testing/automationHub';
import { newWorld, type FireWorld } from './testing/fireParts';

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
confirm = true
`;

const START = Date.parse('2026-01-01T00:00:00Z');
const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;

let hub: AutomationHub;
let world: FireWorld;
let id: number;
let parentId: number;

const settings = () => ({
  name: 'Nightly', workflow: 'auto', defaultProfile: 'std', maxParallel: 2,
  trigger: { kind: 'schedule' as const, days: 'daily' as const, times: ['09:00'], timeZone: 'Asia/Tokyo' },
  target: { kind: 'fixed' as const, request: 'Look for stale files' },
});

beforeEach(async () => {
  await setUp();
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'auto.toml'), AUTO);
  writeSkill('plan-skill', `hold:${path.join(fixture.root, 'plan')} {{task.description}}`);
  world = newWorld();
  hub = await buildAutomationHub(world);
  const made = await hub.service.create({ projectId: 1, ...settings() }, OPERATOR_PRINCIPAL);
  id = made.id;
  parentId = made.threadId;
  await enable();
});

afterEach(async () => {
  hub.parts.schedule.close();
  hub.parts.runner.close();
  await hub.app.close();
  await tearDown();
});

const post = (url: string, payload?: object) => hub.app.inject({ method: 'POST', url: `/api/automations/${id}${url}`, payload });
const preview = async (): Promise<AutomationPreviewView> => (await post('/preview')).json();
async function enable(): Promise<void> {
  const answered = await post('/enable', { fingerprint: (await preview()).fingerprint });
  expect(answered.statusCode, answered.body).toBe(200);
}
const fires = () => hub.parts.fires.page(id, 20, null).reverse();
const row = () => harness.db.prepare('SELECT enabled, paused_reason AS paused, failures FROM automations WHERE id = ?').get(id);
const runsMade = () => harness.db.prepare("SELECT COUNT(*) FROM runs WHERE engine = 'steps'").pluck().get() as number;
const tick = async (now: number): Promise<void> => {
  world.now = now;
  await hub.parts.schedule.look();
};
const noRoom = () => whileResourcesAreMeasured(() => {
  throw new ResourceExhaustedError('local', { ok: false, memAvailablePercent: 1, memAvailablePercentMin: 10, loadPerCore: 0, loadPerCoreMax: 2, reasons: [], skipped: null });
});

function gateway(): { reached: Promise<void>; wait: () => Promise<void>; open: () => void } {
  let arrive!: () => void;
  let open!: () => void;
  const reached = new Promise<void>((resolve) => { arrive = resolve; });
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { reached, wait: () => { arrive(); return opened; }, open };
}

const STAGES = {
  'its contents are read': () => {
    const held = gateway();
    const real = hub.preview.look.bind(hub.preview);
    vi.spyOn(hub.preview, 'look').mockImplementationOnce(async (...args) => {
      const found = await real(...args);
      await held.wait();
      return found;
    });
    return held;
  },
  'the room is measured': () => {
    const held = gateway();
    let first = true;
    whileResourcesAreMeasured((() => {
      if (!first) return undefined;
      first = false;
      return held.wait();
    }) as () => void);
    return held;
  },
};
type Stage = keyof typeof STAGES;
const stages = Object.keys(STAGES) as Stage[];

/** The first fire at work, then the second held at `stage` while `meanwhile` happens. */
async function secondHeld(stage: Stage, meanwhile: () => unknown): Promise<void> {
  await tick(START + DAY);
  await handedOver(fires()[0].runId!, 'plan');
  const held = STAGES[stage]();
  world.now = START + 2 * DAY;
  const looking = hub.parts.schedule.look();
  await held.reached;
  await meanwhile();
  held.open();
  await looking;
}

async function firstWaits(): Promise<void> {
  report(await handedOver(fires()[0].runId!, 'plan'));
  release('plan');
  await until(() => statusOf(fires()[0].runId!) === 'phase_review', 'the confirmation', 60_000);
}

describe.each(stages)('while %s', { timeout: 180_000 }, (stage) => {
  it.each([
    ['its next time comes', 'superseded', () => { world.now = START + 3 * DAY; }],
    ['it grows older than a day', 'hub_was_stopped', () => {
      world.now = START + 3 * DAY + HOUR;
      harness.db.prepare("UPDATE automations SET next_at = '2027-01-01T00:00:00.000Z'").run();
    }],
    ['a newer fire is recorded', 'superseded', () => {
      hub.parts.fires.insertDue({
        automationId: id, number: 9, automationRev: 1, approvalNo: 1, dueAt: new Date(world.now).toISOString(),
        input: { title: 'Newer', request: 'r', author: null, fetchedAt: '' }, startRequestId: 'newer',
      }, 'at:newer');
    }],
    ['a run before it starts to wait for a person', 'waiting_for_person', firstWaits],
    ['as many runs are at work as it takes', 'busy', () => { harness.db.prepare('UPDATE automations SET max_parallel = 1').run(); }],
  ])('starts no run of a fire when %s', async (_what, reason, meanwhile) => {
    await secondHeld(stage, meanwhile);
    expect(fires()[1]).toMatchObject({ state: 'skipped', reason, runId: null });
    expect(runsMade()).toBe(1);
    expect(row()).toMatchObject({ enabled: 1, failures: 0 });
    const child = fires()[1].childThreadId;
    if (child !== null) expect(threads.find(child)!.archivedAt).not.toBeNull();
  });

  const answered = async (request: ReturnType<typeof post>): Promise<void> => {
    const { statusCode, body } = await request;
    expect(statusCode, body).toBe(200);
  };
  const off = () => until(() => (row() as { enabled: number }).enabled === 0, 'it to be off before the lock is let go', 10_000);
  const acts: Record<string, () => Promise<unknown>> = {
    'turned off': () => answered(post('/disable', {})),
    edited: () => answered(hub.app.inject({
      method: 'PUT', url: `/api/automations/${id}`, payload: { ...settings(), serverName: null, baseBranch: null, rev: 1 },
    })),
    deleted: () => answered(hub.app.inject({ method: 'DELETE', url: `/api/automations/${id}?running=keep` })),
    'put away': () => hub.parts.threadArchive.archive(parentId, OPERATOR_PRINCIPAL, { endConversations: true }),
  };

  it.each(Object.keys(acts))('starts no run of an automation %s meanwhile', async (what) => {
    const held = STAGES[stage]();
    world.now = START + DAY;
    const looking = hub.parts.schedule.look();
    await held.reached;
    const acting = acts[what]();
    // A turning off is written at once, while the look still holds the automation's lock.
    if (what === 'turned off') await off();
    held.open();
    await Promise.all([acting, looking]);
    await hub.parts.runner.recover();
    expect(runsMade()).toBe(0);
  });
});

describe('turning on and off at once', { timeout: 120_000 }, () => {
  async function held() {
    const { fingerprint } = await preview();
    const gate = gateway();
    const real = hub.preview.show.bind(hub.preview);
    vi.spyOn(hub.preview, 'show').mockImplementationOnce(async (...args) => {
      await gate.wait();
      return real(...args);
    });
    const enabling = post('/enable', { fingerprint }).then((answered) => answered);
    await gate.reached;
    return { open: gate.open, enabling };
  }

  it('is off when turned off after being turned on', async () => {
    const { open, enabling } = await held();
    const disabling = post('/disable', {}).then((answered) => answered);
    await until(() => (row() as { enabled: number }).enabled === 0, 'it to be off', 10_000);
    open();
    expect((await enabling).json()).toMatchObject({ code: 'turned_off_meanwhile' });
    expect((await disabling).statusCode).toBe(200);
    expect(row()).toMatchObject({ enabled: 0 });
  });

  it('is on when turned on after being turned off', async () => {
    const { fingerprint } = await preview();
    const [off, on] = await Promise.all([post('/disable', {}), post('/enable', { fingerprint })]);
    expect([off.statusCode, on.statusCode]).toEqual([200, 200]);
    expect(row()).toMatchObject({ enabled: 1 });
  });
});

describe('a fire of an approval before', { timeout: 180_000 }, () => {
  it('is not started, and says nothing of the approval that is on', async () => {
    await tick(START + DAY);
    await handedOver(fires()[0].runId!, 'plan');
    const held = vi.spyOn(hub.parts.runner, 'recover').mockResolvedValue();
    await tick(START + 2 * DAY);
    held.mockRestore();
    await enable();
    await hub.parts.runner.recover();
    expect(fires()[1]).toMatchObject({ state: 'cancelled', reason: 'settings_changed' });

    harness.db.prepare("UPDATE run_steps SET state = 'failed', reason = 'agent_gone'").run();
    harness.db.prepare("UPDATE runs SET status = 'failed'").run();
    await hub.parts.runner.recover();
    expect(fires()[0]).toMatchObject({ state: 'ended', reason: 'stopped_by_hub' });
    expect(row()).toMatchObject({ enabled: 1, failures: 0 });
    expect(runsMade()).toBe(1);
  });

  it('records a time that had passed when it is turned on again, without running it', async () => {
    world.now = START + DAY + HOUR;
    await enable();
    expect(fires()).toHaveLength(1);
    expect(fires()[0]).toMatchObject({ state: 'skipped', reason: 'settings_changed', dueAt: '2026-01-02T00:00:00.000Z' });
    expect(runsMade()).toBe(0);
  });

  it('is not taken to have been overtaken by a clock set back while it waits for room', async () => {
    noRoom();
    await tick(START + DAY);
    await tick(START + DAY - HOUR);
    whileResourcesAreMeasured(() => undefined);
    world.now = START + DAY + 1000;
    await hub.parts.runner.recover();
    expect(fires()[0]).toMatchObject({ state: 'started', reason: null });
    await starter.stop(fires()[0].childThreadId!, fires()[0].runId!);
  });
});
