// Turning an automation on and off, over the hub's own parts.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationPreviewView } from '@azito/contract';
import {
  fixture, harness, runCount, setUp, starter, statusOf, tearDown, whileResourcesAreMeasured, writeSkill,
} from '../../app/testing/workflowStartHarness';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import { WorkflowRunError } from '../workflows/start/WorkflowRunStarter';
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
`;

const START = Date.parse('2026-01-01T00:00:00Z');
const DAY = 24 * 60 * 60_000;

let hub: AutomationHub;
let world: FireWorld;
let id: number;

beforeEach(async () => {
  await setUp();
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'auto.toml'), AUTO);
  world = newWorld();
  hub = await buildAutomationHub(world);
  ({ id } = await hub.service.create({
    projectId: 1, name: 'Nightly', workflow: 'auto', defaultProfile: 'std',
    trigger: { kind: 'schedule', days: 'daily', times: ['09:00'], timeZone: 'Asia/Tokyo' },
    target: { kind: 'fixed', request: 'Look for stale files' },
  }, OPERATOR_PRINCIPAL));
});

afterEach(async () => {
  hub.parts.runner.close();
  await hub.app.close();
  await tearDown();
});

const post = (url: string, payload?: object) => hub.app.inject({ method: 'POST', url: `/api/automations/${id}${url}`, payload });
const preview = async (): Promise<AutomationPreviewView> => (await post('/preview')).json();
const enable = async () => post('/enable', { fingerprint: (await preview()).fingerprint });
const enabled = () => harness.db.prepare('SELECT enabled FROM automations').pluck().get();
const fires = () => hub.parts.fires.page(id, 20, null).reverse();
const tick = async (now: number): Promise<void> => {
  world.now = now;
  await hub.parts.schedule.look();
};
const noRoom = () => whileResourcesAreMeasured(() => {
  throw new ResourceExhaustedError('local', { ok: false, memAvailablePercent: 1, memAvailablePercentMin: 10, loadPerCore: 0, loadPerCoreMax: 2, reasons: [], skipped: null });
});

describe('turning an automation on', { timeout: 120_000 }, () => {
  it('takes what was shown only, and answers with what would run now', async () => {
    const shown = await preview();
    expect(shown.approved).toBeNull();
    writeSkill('plan-skill', 'Another thing {{task.description}}');
    hub.sidekickLoader.invalidateCache();
    const refused = await post('/enable', { fingerprint: shown.fingerprint });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'settings_changed', current: { fingerprint: expect.any(String) } });
    expect(refused.json().current.fingerprint).not.toBe(shown.fingerprint);
    expect(enabled()).toBe(0);

    const answered = await post('/enable', { fingerprint: refused.json().current.fingerprint });
    expect(answered.statusCode, answered.body).toBe(200);
    expect(answered.json()).toMatchObject({ enabled: true, pausedReason: null });
    expect(harness.db.prepare('SELECT next_at FROM automations').pluck().get()).toBe('2026-01-02T00:00:00.000Z');
    expect((await preview()).approved).toMatchObject({
      at: '2026-01-01T00:00:00.000Z', contents: { skills: [{ name: 'plan-skill', body: expect.stringContaining('Another thing') }] },
    });
    for (const url of ['/api/automations', `/api/automations/${id}`]) {
      expect((await hub.app.inject(url)).body).not.toContain('approved');
    }
    expect(world.audited).toContainEqual(expect.objectContaining({ event: 'automation.enabled' }));
    expect(JSON.stringify(world.audited)).not.toContain('Look for stale files');
    expect(JSON.stringify(world.audited)).not.toContain('Another thing');
  });

  it('refuses what cannot run, and what is too large to have been read', async () => {
    const fingerprint = (await preview()).fingerprint!;
    harness.db.prepare('UPDATE projects SET sidekick_prompt = ? WHERE id = 1').run('x'.repeat(2 * 1024 * 1024 + 1));
    const large = await enable();
    expect([large.statusCode, large.json().code]).toEqual([409, 'approval_too_large']);
    fs.rmSync(path.join(fixture.root, 'workflows', 'auto.toml'));
    const gone = await post('/enable', { fingerprint });
    expect(gone.json()).toMatchObject({ code: 'settings_changed', current: { fingerprint: null } });
    expect(enabled()).toBe(0);
  });

  it('forgets what was approved when the settings are edited', async () => {
    await enable();
    const current = (await hub.app.inject(`/api/automations/${id}`)).json();
    const { name, workflow, defaultProfile, serverName, baseBranch, trigger, target, maxParallel, rev } = current;
    await hub.app.inject({
      method: 'PUT', url: `/api/automations/${id}`,
      payload: { name, workflow, defaultProfile, serverName, baseBranch, trigger, target, maxParallel, rev },
    });
    expect(enabled()).toBe(0);
    expect((await preview()).approved).toBeNull();
  });
});

describe('turning an automation off', { timeout: 120_000 }, () => {
  async function atWork(): Promise<void> {
    harness.db.prepare('UPDATE automations SET max_parallel = 3').run();
    await enable();
    await tick(START + DAY);
    noRoom();
    await tick(START + 2 * DAY);
    expect(fires().map((fire) => fire.state)).toEqual(['started', 'reserved']);
  }

  it('leaves the runs at work going unless told, and never starts what had no run', async () => {
    await atWork();
    const tried = (await post('/trial', {
      fingerprint: (await post('/trial/preview', {})).json().fingerprint, requestId: randomUUID(),
    })).json().fire;
    const answered = await post('/disable', {});
    // The one at work; what had no run yet is called off.
    expect(answered.json()).toMatchObject({ enabled: false, nextRunAt: expect.any(String), running: 1 });
    expect(fires().map((fire) => fire.state)).toEqual(['started', 'cancelled', 'cancelled']);
    expect(tried.state).toBe('reserved');
    expect(statusOf(fires()[0].runId!)).toBe('running');
    expect(harness.db.prepare('SELECT next_at, approved_fingerprint FROM automations').get())
      .toEqual({ next_at: null, approved_fingerprint: null });
    expect(world.audited).toContainEqual(expect.objectContaining({ event: 'automation.disabled' }));
    await tick(START + 3 * DAY);
    expect(fires()).toHaveLength(3);
  });

  it('stops them when told, and can be asked again after one did not stop', async () => {
    await atWork();
    vi.spyOn(starter, 'stop').mockRejectedValueOnce(new WorkflowRunError(409, 'steps_still_running', 'still'));
    const refused = await post('/disable', { running: 'stop' });
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'steps_still_running']);
    expect(enabled()).toBe(0);
    const answered = await post('/disable', { running: 'stop' });
    expect(answered.statusCode, answered.body).toBe(200);
    expect(answered.json().running).toBe(0);
    expect(fires()[0]).toMatchObject({ state: 'ended', outcome: 'stopped', reason: 'stopped_by_user' });
    expect(runCount(fires()[0].childThreadId!)).toBe(1);
  });
});
