// Automations over issues, over the hub's own parts: the provider is held in memory, the clock is moved by hand.
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationPreviewView } from '@azito/contract';
import { fixture, handedOver, harness, release, setUp, starter, tearDown, threads, whileResourcesAreMeasured, writeSkill } from '../../app/testing/workflowStartHarness';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { automationFireSource } from '../held-answers/sources/automationFireSource';
import { GitProviderHttpError } from '../git/providers/types';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import { until } from '../sessions/testing/sessionHarness';
import { buildAutomationHub, restartAutomationHub, type AutomationHub } from './testing/automationHub';
import { newWorld, type FireWorld } from './testing/fireParts';

vi.mock('../prompt/PromptModuleLoader', () => ({ loadPromptModules: () => ({}) }));

const WORKFLOW = `
name = "fix"
label = "Fix"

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
max_parallel = 3

[[steps]]
id = "plan"
skill = "plan-skill"
`;

const START = Date.parse('2026-01-01T00:00:00Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let hub: AutomationHub;
let world: FireWorld;
let automationId: number;
let parentId: number;
let repositoryId: number;

const issues = () => world.provider;
const takesOutsideText = (takes: boolean) => harness.db.prepare('UPDATE project_servers SET input_policy = ? WHERE project_id = 1')
  .run(takes ? 'manual_approval' : 'deny');

const settings = (more: { labels?: string[]; maxParallel?: number; schedule?: boolean; allowedAuthors?: string[] } = {}) => ({
  projectId: 1, name: 'Fixer', workflow: 'fix', defaultProfile: 'std', maxParallel: more.maxParallel ?? 3,
  trigger: more.schedule
    ? { kind: 'schedule' as const, days: 'daily' as const, times: ['09:00'], timeZone: 'Asia/Tokyo' }
    : { kind: 'issue' as const },
  target: {
    kind: 'issues' as const, repositoryId, labels: more.labels ?? ['ready'],
    allowedAuthors: (more.allowedAuthors ?? []).map((login) => ({ login })),
  },
});

async function make(more: Parameters<typeof settings>[0] = {}): Promise<void> {
  const made = await hub.service.create(settings(more), OPERATOR_PRINCIPAL);
  automationId = made.id;
  parentId = made.threadId;
}

beforeEach(async () => {
  await setUp();
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'fix.toml'), WORKFLOW);
  writeSkill('plan-skill', `hold:${path.join(fixture.root, 'plan')} {{task.description}}`);
  world = newWorld();
  hub = await buildAutomationHub(world);
  takesOutsideText(true);
  repositoryId = hub.parts.projectRepo.addRepository(1, 'https://github.com/owner/repo', 'repo', 'github', 'owner', 'repo');
});

afterEach(async () => {
  hub.parts.watch.close();
  hub.parts.schedule.close();
  hub.parts.runner.close();
  await hub.app.close();
  await tearDown();
});

const post = (url: string, payload?: object) => hub.app.inject({ method: 'POST', url: `/api/automations/${automationId}${url}`, payload });
const preview = async (): Promise<AutomationPreviewView> => (await post('/preview')).json();
const tryEnable = async (includeExisting?: boolean) => {
  const { fingerprint, problems } = await preview();
  expect(problems).toEqual([]);
  return post('/enable', { fingerprint, includeExisting });
};
async function enable(includeExisting?: boolean): Promise<void> {
  const answered = await tryEnable(includeExisting);
  expect(answered.statusCode, answered.body).toBe(200);
}
/** A look of the watch, late enough that the issues are read again. */
async function look(at: number = world.now + 6 * MINUTE): Promise<void> {
  world.now = at;
  await hub.parts.watch.look();
}
const fires = () => hub.parts.fires.page(automationId, 100, null).reverse();
const fireOf = (number: number) => fires().filter((fire) => fire.input.issue?.number === number).at(-1)!;
const states = () => fires().map((fire) => [fire.input.issue?.number ?? null, fire.state, fire.reason]);
const source = () => automationFireSource({
  fires: hub.parts.fires, automations: hub.parts.automations, approval: hub.parts.approval, preview: hub.preview, warn: () => undefined,
});
let answers = 0;
async function answer(number: number, action: 'start' | 'decline', rev?: string, answerId = `a${++answers}`): Promise<void> {
  const item = String(fireOf(number).id);
  await source().answer(item, { rev: rev ?? source().read(item)!.rev, answer: { action }, answerId, actor: OPERATOR_PRINCIPAL });
}
const reaches = (number: number, state: string) => until(() => fireOf(number).state === state, `issue ${number} to be ${state}`, 60_000);
/** What the run of a fire was made from. */
const runText = (number: number) => JSON.parse((harness.db.prepare(
  'SELECT s.content FROM runs r JOIN run_snapshots s ON s.run_id = r.id WHERE r.start_request_id = ?',
).get(fireOf(number).startRequestId) as { content: string }).content).target.task as {
  title: string; description: string; external?: { title: string; description: string };
};
const seen = () => harness.db.prepare('SELECT source_key FROM automation_seen ORDER BY source_key').pluck().all() as string[];
const key = (number: number) => `issue:${repositoryId}#${number}`;
const pushed = () => world.events.flatMap((event) => (event.type === 'automation:approval_waiting' ? [event.payload.numbers] : []));
const stopRun = async (number: number) => starter.stop(fireOf(number).childThreadId!, fireOf(number).runId!);

describe('turning on over issues', { timeout: 180_000 }, () => {
  it('leaves out what is open then, and takes what gets the label after', async () => {
    issues().put(1, { title: 'Old', body: 'old' });
    await make();
    expect((await preview()).issues).toMatchObject({ matching: 1, unhandled: 1, overLimit: false, unattended: { count: 0 } });
    await enable();
    expect(seen()).toEqual([key(1)]);
    issues().put(2, { title: 'New', body: 'new' });
    issues().put(3, { title: 'Other label', body: '', labels: ['bug'] });
    await look();
    expect(states()).toEqual([[2, 'waiting_approval', null]]);
    expect(pushed()).toEqual([[2]]);
  });

  it('takes what is open when asked to', async () => {
    issues().put(1, { title: 'Old', body: 'old' });
    await make();
    await enable(true);
    await look();
    expect(states()).toEqual([[1, 'waiting_approval', null]]);
  });

  it('is refused when a page fails, and over the limit only for a baseline', async () => {
    await make();
    for (let number = 1; number <= 3; number += 1) issues().put(number, { title: `${number}`, body: '' });
    issues().pageSize = 2;
    issues().onRead = (_what, page) => { if (page === 2) throw new GitProviderHttpError('GitHub API 500: secret', 500, null); };
    const failed = (await tryEnable()).json();
    expect(failed).toMatchObject({ code: 'issues_unreadable' });
    expect(failed.error).not.toContain('secret');
    expect(seen()).toEqual([]);

    issues().onRead = null;
    issues().pageSize = 100;
    for (let number = 1; number <= 1001; number += 1) issues().put(number, { title: `${number}`, body: '' });
    expect((await tryEnable()).json()).toMatchObject({ code: 'too_many_issues' });
    expect(hub.parts.automations.find(automationId)!.enabled).toBe(false);
    await enable(true);
  });

  it('is refused on a server that does not take text written outside', async () => {
    takesOutsideText(false);
    await make();
    expect((await preview()).problems).toMatchObject([{ code: 'input_policy_deny' }]);
  });

  it('gives way to the thread being put away and restored while it was looked at', async () => {
    await make();
    issues().put(1, { title: 'One', body: '' });
    let once = true;
    issues().onRead = async () => {
      if (!once) return;
      once = false;
      await hub.parts.threadArchive.archive(parentId, OPERATOR_PRINCIPAL, { endConversations: false });
      await hub.parts.threadArchive.unarchive(parentId);
    };
    const { fingerprint } = await preview();
    once = true;
    const answered = await post('/enable', { fingerprint });
    expect(answered.json()).toMatchObject({ code: 'turned_off_meanwhile' });
    expect(hub.parts.automations.find(automationId)!.enabled).toBe(false);
  });
});

describe('the watch', { timeout: 180_000 }, () => {
  it('keeps at most 20 waiting, oldest first, and reads past what was dealt with', async () => {
    await make();
    await enable();
    issues().pageSize = 7;
    for (let number = 1; number <= 45; number += 1) issues().put(number, { title: `${number}`, body: '' });
    await look();
    expect(fires().map((fire) => fire.input.issue!.number)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(pushed()).toHaveLength(1);
    await look();
    expect(fires()).toHaveLength(20);
    await answer(3, 'decline');
    await look();
    expect(fires()).toHaveLength(21);
    expect(fireOf(21).state).toBe('waiting_approval');
  });

  it('reads once in five minutes and takes an issue once, whatever is done to its label', async () => {
    await make();
    await enable();
    issues().put(1, { title: 'One', body: '' });
    await look();
    const read = issues().reads.list;
    await look(world.now + MINUTE);
    expect(issues().reads.list).toBe(read);
    await answer(1, 'decline');
    issues().edit(1, { labels: [] });
    await look();
    issues().edit(1, { labels: ['ready'] });
    await look();
    expect(states()).toEqual([[1, 'skipped', 'declined']]);
  });

  it('writes nothing when the automation is turned off or changed while it reads', async () => {
    await make();
    await enable();
    issues().put(1, { title: 'One', body: '' });
    issues().onRead = async () => { await hub.service.disable(automationId, 'keep', OPERATOR_PRINCIPAL); };
    await look();
    expect(fires()).toEqual([]);
    expect(seen()).toEqual([]);
  });

  it('counts no failure, tells of the third once, waits as long as asked, and starts over after a read', async () => {
    await make();
    await enable();
    const unreadable = () => world.events.filter((event) => event.type === 'automation:issues_unreadable');
    issues().failure = new GitProviderHttpError('GitHub API 401: token ghp_x', 401, null);
    await look();
    await look();
    expect(unreadable()).toHaveLength(0);
    await look();
    await look();
    expect(unreadable()).toHaveLength(1);
    expect(hub.parts.automations.find(automationId)!.enabled).toBe(true);
    expect(harness.db.prepare('SELECT failures FROM automations').pluck().get()).toBe(0);
    expect(world.warnings.join()).not.toContain('ghp_x');

    issues().failure = new GitProviderHttpError('GitHub API 429', 429, 60 * MINUTE);
    await look();
    const read = issues().reads.list;
    issues().failure = null;
    await look(world.now + 30 * MINUTE);
    expect(issues().reads.list).toBe(read);
    await look(world.now + 31 * MINUTE);
    expect(hub.parts.issues.readState(automationId)).toMatchObject({ failures: 0, retryAt: null });
  });

  it('reads nothing while the hub may not start anything', async () => {
    await make();
    await enable();
    const read = issues().reads.list;
    world.blocked = true;
    await look();
    expect(issues().reads.list).toBe(read);
  });

  it('skips an issue with more words than a run is given', async () => {
    await make();
    await enable();
    issues().put(1, { title: 'Huge', body: 'x'.repeat(100_001) });
    await look();
    expect(states()).toEqual([[1, 'skipped', 'input_too_large']]);
    expect(fires()[0].input.request).toBe('');
    expect(pushed()).toEqual([]);
  });

  it('takes the oldest one at a scheduled time, says when there is none, and passes a time while one waits', async () => {
    await make({ schedule: true });
    await enable();
    await look(START + DAY);
    expect(states()).toEqual([[null, 'skipped', 'no_target']]);
    issues().put(5, { title: 'Five', body: '' });
    issues().put(4, { title: 'Four', body: '' });
    await look(START + 2 * DAY);
    expect(states().at(-1)).toEqual([4, 'waiting_approval', null]);
    expect(fireOf(4).dueAt).toBe('2026-01-03T00:00:00.000Z');
    await look(START + 3 * DAY);
    expect(states().at(-1)).toEqual([null, 'skipped', 'waiting_for_person']);
    expect(seen()).not.toContain(key(5));
  });

  it('keeps a scheduled issue waiting for room past ten minutes: it is not failed', async () => {
    issues().user('alice');
    await make({ schedule: true, allowedAuthors: ['alice'] });
    await enable();
    issues().put(4, { title: 'Four', body: '', author: 'alice' });
    whileResourcesAreMeasured(() => {
      throw new ResourceExhaustedError('local', { ok: false, memAvailablePercent: 1, memAvailablePercentMin: 10, loadPerCore: 0, loadPerCoreMax: 2, reasons: [], skipped: null });
    });
    await look(START + DAY);
    await until(() => fireOf(4).reason === 'insufficient_resources', 'the fire to wait for room', 60_000);
    world.now += 30 * MINUTE;
    await hub.parts.runner.recover();
    expect(states()).toEqual([[4, 'reserved', 'insufficient_resources']]);
    whileResourcesAreMeasured(() => undefined);
  });
});

describe('a person\'s answer', { timeout: 180_000 }, () => {
  const BODY = 'first line\r\nzero\u200bwidth';

  async function oneWaiting(more: Parameters<typeof settings>[0] = {}): Promise<void> {
    await make(more);
    await enable();
    issues().put(1, { title: 'Broken\nthing', body: BODY });
    await look();
  }

  it('starts the run on the text that was shown, as someone outside\'s', async () => {
    await oneWaiting();
    const item = String(fireOf(1).id);
    const detail = await source().detail(item) as { text: string; settings: string; bodyChanged: boolean };
    expect(detail).toMatchObject({ text: '#1 Broken thing\n\nfirst line\nzero\u200bwidth', settings: 'same', bodyChanged: false });
    await answer(1, 'start', undefined, 'once');
    await answer(1, 'start', 'whatever', 'once');
    await reaches(1, 'started');
    expect(runText(1)).toMatchObject({
      title: '#1 Broken thing', description: detail.text, external: { title: '#1 Broken thing', description: '' },
    });
    // The body is on no row a device that may only read is given: not the subthread's.
    expect(harness.db.prepare('SELECT input_trust AS trust, description FROM tasks WHERE id = ?').get(fireOf(1).childThreadId))
      .toEqual({ trust: 'untrusted', description: null });
    expect(JSON.stringify(world.audited)).toContain('automation.fire_approved');
    expect(JSON.stringify(world.audited)).not.toContain('zero');
    release('plan');
  });

  it('asks again when the issue was rewritten, and runs only what was shown', async () => {
    await oneWaiting();
    const before = source().read(String(fireOf(1).id))!.rev;
    issues().edit(1, { body: 'do something else' });
    await answer(1, 'start');
    await reaches(1, 'waiting_approval');
    expect(fireOf(1)).toMatchObject({ reason: 'body_changed', rev: 2, childThreadId: null });
    expect(pushed()).toEqual([[1], [1]]);
    await expect(answer(1, 'start', before)).rejects.toMatchObject({ code: 'changed' });
    await answer(1, 'start');
    await reaches(1, 'started');
    expect(runText(1).description).toBe('#1 Broken thing\n\ndo something else');
  });

  it.each<[string, () => void, string]>([
    ['closed', () => issues().edit(1, { state: 'closed' }), 'issue_closed'],
    ['unlabelled', () => issues().edit(1, { labels: [] }), 'label_removed'],
    ['deleted', () => issues().remove(1), 'issue_gone'],
  ])('calls off an issue that was %s, and keeps it dealt with', async (_name, change, reason) => {
    await oneWaiting();
    change();
    await answer(1, 'start');
    await reaches(1, 'cancelled');
    expect(fireOf(1)).toMatchObject({ reason, runId: null });
    expect(seen()).toContain(key(1));
  });

  it('waits while the issue cannot be read, also over a restart, and starts once it can', async () => {
    await oneWaiting();
    issues().onRead = (what) => { if (what === 'get') throw new TypeError('fetch failed'); };
    await answer(1, 'start');
    await until(() => fireOf(1).reason === 'issue_unreadable', 'the fire to say why it waits', 60_000);
    expect(fireOf(1).state).toBe('reserved');
    issues().onRead = null;
    hub = await restartAutomationHub(world, hub);
    await reaches(1, 'started');
    expect(runText(1).description).toContain('first line');
  });

  it('turns it off when a repository watched without a label became public', async () => {
    await oneWaiting({ labels: [] });
    issues().isPublic = true;
    await answer(1, 'start');
    await until(() => !hub.parts.automations.find(automationId)!.enabled, 'it to be turned off', 60_000);
    expect(hub.parts.automations.find(automationId)!.pausedReason).toBe('changed');
    expect(seen()).toEqual([]);
  });

  it('runs an approved issue after a restart that came before it was taken up', async () => {
    await oneWaiting();
    world.blocked = true;
    await answer(1, 'start');
    hub = await restartAutomationHub(world, hub);
    expect(fireOf(1).state).toBe('reserved');
    world.blocked = false;
    await hub.parts.runner.recover();
    await reaches(1, 'started');
    expect(runText(1).description).toContain('first line');
  });

  it('runs the copy that was approved when the issue is rewritten while it is read again', async () => {
    await oneWaiting();
    issues().onRead = (what) => { if (what === 'get') issues().edit(1, { body: 'written after the read' }); };
    await answer(1, 'start');
    await reaches(1, 'started');
    expect(runText(1).description).toBe('#1 Broken thing\n\nfirst line\nzero\u200bwidth');
  });

  it.each<[string, number, string, string]>([
    ['has moved', 301, 'cancelled', 'repository_moved'],
    ['cannot be read with the key in use', 403, 'reserved', 'issue_unreadable'],
  ])('when the issue %s', async (_name, status, state, reason) => {
    await oneWaiting();
    issues().onRead = (what) => { if (what === 'get') throw new GitProviderHttpError('refused', status, null); };
    await answer(1, 'start');
    await until(() => fireOf(1).reason === reason, `the fire to say ${reason}`, 60_000);
    expect(fireOf(1).state).toBe(state);
  });

  it('does not take a 404 for a deleted issue when the repository cannot be read either', async () => {
    await oneWaiting();
    issues().remove(1);
    issues().onRead = null;
    vi.spyOn(issues(), 'isPublicRepository').mockRejectedValue(new GitProviderHttpError('GitHub API 404', 404, null));
    await answer(1, 'start');
    await until(() => fireOf(1).reason === 'issue_unreadable', 'the fire to wait', 60_000);
    expect(fireOf(1).state).toBe('reserved');
  });

  it('is taken by each of two automations that watch the same repository', async () => {
    await make();
    await enable();
    const first = automationId;
    await make();
    await enable();
    issues().put(1, { title: 'One', body: '' });
    await look();
    expect([first, automationId].map((id) => hub.parts.fires.page(id, 10, null).map((fire) => fire.state)))
      .toEqual([['waiting_approval'], ['waiting_approval']]);
  });

  it('keeps an approved issue waiting for room, however long', async () => {
    await oneWaiting({ maxParallel: 1 });
    await answer(1, 'start');
    await reaches(1, 'started');
    issues().put(2, { title: 'Two', body: '' });
    await look(world.now + 2 * DAY);
    await answer(2, 'start');
    await until(() => fireOf(2).reason === 'busy', 'the fire to say why it waits', 60_000);
    expect(fireOf(2).state).toBe('reserved');
    await stopRun(1);
    await hub.parts.runner.recover();
    await reaches(2, 'started');
  });
});

describe('what never ran is not dealt with', { timeout: 180_000 }, () => {
  async function waitingAndApproved(): Promise<void> {
    await make({ maxParallel: 1 });
    await enable();
    issues().put(1, { title: 'One', body: '' });
    issues().put(2, { title: 'Two', body: '' });
    await look();
    // Held for room by the hub being blocked: approved, with no run.
    world.blocked = true;
    await answer(1, 'start');
    world.blocked = false;
  }

  it.each<[string, () => Promise<unknown>]>([
    ['turned off', () => hub.service.disable(automationId, 'keep', OPERATOR_PRINCIPAL)],
    ['changed', () => hub.service.update(automationId, { ...settings({ maxParallel: 2 }), serverName: null, baseBranch: null, rev: 1 }, OPERATOR_PRINCIPAL)],
    ['put away with its thread', () => hub.parts.threadArchive.archive(parentId, OPERATOR_PRINCIPAL, { endConversations: false })],
  ])('gives both issues back when the automation is %s', async (_name, act) => {
    world.blocked = false;
    await waitingAndApproved();
    await act();
    expect(fires().map((fire) => fire.state)).toEqual(['cancelled', 'cancelled']);
    expect(seen()).toEqual([]);
  });

  it('shows how many there are to take on the next turning on', async () => {
    await make();
    await enable();
    issues().put(1, { title: 'One', body: '' });
    await look();
    await hub.service.disable(automationId, 'keep', OPERATOR_PRINCIPAL);
    issues().put(2, { title: 'Two', body: '' });
    expect((await preview()).issues).toMatchObject({ matching: 2, unhandled: 2 });
    await enable(true);
    await look();
    expect(fires().slice(1).map((fire) => [fire.input.issue!.number, fire.state])).toEqual([[1, 'waiting_approval'], [2, 'waiting_approval']]);
  });

  it('keeps a run\'s issue and a declined one dealt with', async () => {
    await make();
    await enable();
    issues().put(1, { title: 'One', body: '' });
    issues().put(2, { title: 'Two', body: '' });
    await look();
    await answer(1, 'start');
    await reaches(1, 'started');
    await answer(2, 'decline');
    await hub.service.disable(automationId, 'keep', OPERATOR_PRINCIPAL);
    expect(seen()).toEqual([key(1), key(2)]);
    expect((await preview()).issues).toMatchObject({ unhandled: 0 });
    await handedOver(fireOf(1).runId!, 'plan');
  });

  it('tells the lists to read again when it is removed with an issue waiting', async () => {
    await make();
    await enable();
    issues().put(1, { title: 'One', body: '' });
    await look();
    const item = String(fireOf(1).id);
    world.events.length = 0;
    await hub.service.delete(automationId, undefined, OPERATOR_PRINCIPAL);
    expect(source().read(item)).toBeNull();
    expect(world.events).toContainEqual({ type: 'thread:updated', payload: { threadId: parentId } });
  });

  it('takes back what waits for an answer when it is turned off, so that no answer starts it', async () => {
    await make();
    await enable();
    issues().put(1, { title: 'One', body: '' });
    await look();
    const item = String(fireOf(1).id);
    const { rev } = source().read(item)!;
    await hub.service.disable(automationId, 'keep', OPERATOR_PRINCIPAL);
    expect(source().read(item)!.open).toBe(false);
    expect(source().list()).toEqual([]);
    await expect(answer(1, 'start', rev)).rejects.toMatchObject({ code: 'already_answered' });
    expect(threads.list({ parentId })).toEqual([]);
  });
});

describe('the reads before a start', { timeout: 180_000 }, () => {
  it('each have a time limit, also the one of whether the repository is public', async () => {
    await make({ labels: [] });
    await enable();
    issues().put(1, { title: 'One', body: '' });
    await look();
    const read = vi.spyOn(issues(), 'getIssue');
    const visibility = vi.spyOn(issues(), 'isPublicRepository');
    await answer(1, 'start');
    await reaches(1, 'started');
    expect(read.mock.calls.at(-1)).toMatchObject([expect.anything(), 1, { fresh: true, signal: expect.any(AbortSignal) }]);
    expect(visibility.mock.calls).toContainEqual([expect.anything(), { signal: expect.any(AbortSignal) }]);
  });
});

describe('a repository that is slow or large', { timeout: 180_000 }, () => {
  const numbers = () => fires().map((fire) => fire.input.issue?.number);
  /** Every read gets through `pages` pages before it is cut. */
  function cutAfter(pages: number, error: Error = new DOMException('timed out', 'TimeoutError')): number[] {
    let served = 0;
    const asked: number[] = [];
    issues().onRead = (what, page) => {
      if (what !== 'list') return;
      asked.push(page);
      if (served === pages) {
        served = 0;
        throw error;
      }
      served += 1;
    };
    return asked;
  }

  async function sevenOfWhichFiveAreDealtWith(more: Parameters<typeof settings>[0] = {}): Promise<void> {
    issues().pageSize = 1;
    for (let number = 1; number <= 5; number += 1) issues().put(number, { title: `${number}`, body: '' });
    await make(more);
    await enable();
    issues().put(6, { title: '6', body: '' });
    issues().put(7, { title: '7', body: '' });
  }

  it('goes on from where the read before was cut, keeps what it got and counts no failure', async () => {
    await sevenOfWhichFiveAreDealtWith();
    const asked = cutAfter(3);
    await look();
    expect(numbers()).toEqual([]);
    await look();
    expect(numbers()).toEqual([6]);
    await look();
    expect(numbers()).toEqual([6, 7]);
    expect(asked).toEqual([1, 2, 3, 4, 4, 5, 6, 7, 7]);
    expect(hub.parts.issues.readState(automationId).failures).toBe(0);
    // The end was reached: the next read starts over.
    issues().onRead = null;
    const before = issues().reads.list;
    await look();
    expect(issues().reads.list - before).toBe(7);
  });

  it('counts a failure only when not one page could be read', async () => {
    await sevenOfWhichFiveAreDealtWith();
    issues().onRead = () => { throw new TypeError('fetch failed'); };
    await look();
    expect(hub.parts.issues.readState(automationId).failures).toBe(1);
  });

  it('waits as long as asked also when the read was cut short', async () => {
    await sevenOfWhichFiveAreDealtWith();
    cutAfter(3, new GitProviderHttpError('GitHub API 429', 429, 60 * MINUTE));
    await look();
    const read = issues().reads.list;
    await look(world.now + 30 * MINUTE);
    expect(issues().reads.list).toBe(read);
    expect(hub.parts.issues.readState(automationId).failures).toBe(0);
  });

  it('does not say there is nothing at a scheduled time before it has read to the end', async () => {
    await sevenOfWhichFiveAreDealtWith({ schedule: true });
    cutAfter(3);
    await look(START + DAY);
    expect(fires()).toEqual([]);
    expect(hub.parts.automations.nextAt(automationId)).toBe('2026-01-02T00:00:00.000Z');
    await look(world.now + MINUTE);
    expect(states()).toEqual([[6, 'waiting_approval', null]]);
    expect(fireOf(6).dueAt).toBe('2026-01-02T00:00:00.000Z');
  });
});

describe('the clock and the provider\'s waits', { timeout: 180_000 }, () => {
  it('reads again when the clock was set back after a read, and after a wait it could not have been asked for', async () => {
    await make();
    await enable();
    await look(START + 30 * DAY);
    const read = issues().reads.list;
    await look(START);
    expect(issues().reads.list).toBeGreaterThan(read);
    hub.parts.issues.holdReads(automationId, new Date(START + 30 * DAY).toISOString());
    const after = issues().reads.list;
    await look(START + 10 * MINUTE);
    expect(issues().reads.list).toBeGreaterThan(after);
  });

  it('waits a day at most, whatever is asked for', async () => {
    await make();
    await enable();
    issues().failure = new GitProviderHttpError('GitHub API 429', 429, 1e20);
    await look(START);
    expect(hub.parts.issues.readState(automationId).retryAt).toBe(new Date(START + DAY).toISOString());
  });

  it('records a time passed over when an automation over issues is turned on again', async () => {
    await make({ schedule: true });
    await enable();
    world.now = START + DAY + MINUTE;
    await enable();
    expect(states()).toEqual([[null, 'skipped', 'settings_changed']]);
  });

  async function approvedWithoutLabels(): Promise<void> {
    await make({ labels: [] });
    await enable();
    issues().put(1, { title: 'One', body: '' });
    await look();
  }

  it('holds the reads as asked when whether the repository is public is refused', async () => {
    await approvedWithoutLabels();
    vi.spyOn(issues(), 'isPublicRepository').mockRejectedValue(new GitProviderHttpError('GitHub API 429', 429, 60 * MINUTE));
    await answer(1, 'start');
    await until(() => fireOf(1).reason === 'issue_unreadable', 'the fire to wait', 60_000);
    expect(hub.parts.issues.readState(automationId).retryAt).toBe(new Date(world.now + 60 * MINUTE).toISOString());
  });

  it('keeps the fire waiting when only the second asking of the visibility fails, and logs no answer text', async () => {
    await approvedWithoutLabels();
    const visibility = vi.spyOn(issues(), 'isPublicRepository').mockResolvedValueOnce(false)
      .mockRejectedValue(new GitProviderHttpError('GitHub API 500: token ghp_x', 500, null));
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await answer(1, 'start');
    await until(() => fireOf(1).reason === 'issue_unreadable', 'the fire to wait', 60_000);
    expect(fireOf(1).state).toBe('reserved');
    expect(visibility.mock.calls.length).toBeGreaterThan(1);
    expect(warned.mock.calls.join()).not.toContain('ghp_x');
    warned.mockRestore();
  });
});
