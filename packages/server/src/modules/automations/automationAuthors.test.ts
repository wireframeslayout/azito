// Allowed authors, trying an issue and running one again, over the hub's own parts. The provider is held in memory.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationFireView, AutomationPreviewView, AutomationTrialPreview } from '@azito/contract';
import { fixture, harness, release, setUp, starter, tearDown, threads, writeSkill } from '../../app/testing/workflowStartHarness';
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

const MINUTE = 60_000;

let hub: AutomationHub;
let world: FireWorld;
let automationId: number;
let repositoryId: number;

const issues = () => world.provider;

beforeEach(async () => {
  await setUp();
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'fix.toml'), WORKFLOW);
  writeSkill('plan-skill', `hold:${path.join(fixture.root, 'plan')} {{task.description}}`);
  world = newWorld();
  hub = await buildAutomationHub(world);
  harness.db.prepare("UPDATE project_servers SET input_policy = 'manual_approval' WHERE project_id = 1").run();
  repositoryId = hub.parts.projectRepo.addRepository(1, 'https://github.com/owner/repo', 'repo', 'github', 'owner', 'repo');
  issues().user('friend');
});

afterEach(async () => {
  hub.parts.watch.close();
  hub.parts.schedule.close();
  hub.parts.runner.close();
  await hub.app.close();
  await tearDown();
});

const settings = (authors: object[], maxParallel = 3) => ({
  projectId: 1, name: 'Fixer', workflow: 'fix', defaultProfile: 'std', maxParallel,
  trigger: { kind: 'issue' as const },
  target: { kind: 'issues' as const, repositoryId, labels: ['ready'], allowedAuthors: authors as Array<{ login: string }> },
});

async function make(authors: string[] = ['friend'], maxParallel = 3): Promise<void> {
  automationId = (await hub.service.create(settings(authors.map((login) => ({ login })), maxParallel), OPERATOR_PRINCIPAL)).id;
}

const post = (url: string, payload?: object) => hub.app.inject({ method: 'POST', url: `/api/automations/${automationId}${url}`, payload });
const preview = async (): Promise<AutomationPreviewView> => (await post('/preview')).json();
async function enable(includeExisting?: boolean): Promise<void> {
  const { fingerprint, problems } = await preview();
  expect(problems).toEqual([]);
  const answered = await post('/enable', { fingerprint, includeExisting });
  expect(answered.statusCode, answered.body).toBe(200);
}
async function on(authors: string[] = ['friend'], maxParallel = 3): Promise<void> {
  await make(authors, maxParallel);
  await enable();
}
async function look(): Promise<void> {
  world.now += 6 * MINUTE;
  await hub.parts.watch.look();
}
const fires = () => hub.parts.fires.page(automationId, 100, null).reverse();
const fireOf = (number: number) => fires().filter((fire) => fire.input.issue?.number === number).at(-1)!;
const inState = (state: string) => fires().filter((fire) => fire.state === state);
const reaches = (number: number, state: string) => until(() => fireOf(number).state === state, `issue ${number} to be ${state}`, 60_000);
const says = (number: number, reason: string) => until(() => fireOf(number).reason === reason, `issue ${number} to say ${reason}`, 60_000);
const stopRun = async (number: number) => starter.stop(fireOf(number).childThreadId!, fireOf(number).runId!);
const seen = () => harness.db.prepare('SELECT source_key FROM automation_seen ORDER BY source_key').pluck().all() as string[];
const key = (number: number) => `issue:${repositoryId}#${number}`;
const listed = async (): Promise<AutomationFireView[]> => (
  (await hub.app.inject({ method: 'GET', url: `/api/automations/${automationId}/fires` })).json().fires
);
const audited = (event: string) => (world.audited as Array<{ event: string; detail: unknown }>).filter((entry) => entry.event === event);
/** What every run of the automation was told to do. */
const requests = () => harness.db.prepare(`SELECT s.content FROM automation_fires f JOIN runs r ON r.start_request_id = f.start_request_id
  JOIN run_snapshots s ON s.run_id = r.id`).pluck().all().map((content) => JSON.parse(content as string).target.task.description as string);

describe('an issue of an allowed author', { timeout: 180_000 }, () => {
  it('starts without a person, and is on record as that without its text', async () => {
    await on();
    issues().put(1, { title: 'One', body: 'the secret plan', author: 'friend' });
    issues().put(2, { title: 'Two', body: '', author: 'stranger' });
    await look();
    await reaches(1, 'started');
    expect(fireOf(2)).toMatchObject({ state: 'waiting_approval', reason: null });
    expect((await listed()).map((fire) => [fire.issue!.number, fire.unattendedAuthor]).sort()).toEqual([[1, 'friend'], [2, null]]);
    expect(audited('automation.fire_started_unattended')).toMatchObject([{ detail: { issue: 1, author: 'friend' } }]);
    expect(JSON.stringify(world.audited)).not.toContain('the secret plan');
    expect(requests()).toEqual(['#1 One\n\nthe secret plan']);
  });

  it('is still taken after the author changed their name, and not from who took the name', async () => {
    await on();
    issues().rename('friend', 'renamed');
    issues().put(1, { title: 'One', body: '', author: 'renamed' });
    await look();
    await reaches(1, 'started');
    expect((await listed())[0].unattendedAuthor).toBe('renamed');

    issues().leave('renamed');
    issues().user('friend-was-here');
    issues().leave('friend');
    issues().put(2, { title: 'Two', body: '', author: 'renamed' });
    await look();
    expect(fireOf(2).state).toBe('waiting_approval');
  });

  it.each<[string, () => void, string]>([
    ['another has edited', () => issues().rewrite(1, 'colleague', { body: 'changed by another' }), 'edited_by_other'],
    ['whose record cannot be read', () => { issues().recordFailure = new TypeError('fetch failed'); }, 'history_unreadable'],
    ['that was moved here', () => issues().edit(1, { transferred: true }), 'moved'],
    ['written through an app', () => issues().edit(1, { viaApp: true }), 'written_by_app'],
  ])('is asked about when it is one %s', async (_name, change, reason) => {
    await on();
    issues().put(1, { title: 'One', body: '', author: 'friend' });
    change();
    await look();
    expect(fireOf(1)).toMatchObject({ state: 'waiting_approval', reason, unattendedAuthorId: null });
    expect(requests()).toEqual([]);
  });

  async function queuedBehindOne(): Promise<void> {
    await on(['friend'], 1);
    issues().put(1, { title: 'One', body: '', author: 'friend' });
    issues().put(2, { title: 'Two', body: 'as written', author: 'friend' });
    await look();
    await reaches(1, 'started');
    await says(2, 'busy');
  }

  it.each<[string, () => void, string]>([
    ['was rewritten by its author', () => issues().rewrite(2, 'friend', { body: 'rewritten' }), 'body_changed'],
    ['was edited by another and set back', () => issues().rewrite(2, 'colleague', { body: 'as written' }), 'edited_by_other'],
    ['can no longer be vouched for', () => { issues().recordFailure = new TypeError('fetch failed'); }, 'history_unreadable'],
  ])('asks a person just before the start when it %s', async (_name, change, reason) => {
    await queuedBehindOne();
    change();
    await stopRun(1);
    await hub.parts.runner.recover();
    await reaches(2, 'waiting_approval');
    expect(fireOf(2)).toMatchObject({ reason, unattendedAuthorId: null, runId: null });
    expect(requests()).toHaveLength(1);
  });

  it('starts as many as run at once, keeps 30 waiting and records the rest later, with no approval slot used', async () => {
    await on();
    for (let number = 1; number <= 40; number += 1) issues().put(number, { title: `${number}`, body: '', author: 'friend' });
    await look();
    await until(() => inState('started').length === 3, 'three to start', 120_000);
    expect(fires()).toHaveLength(30);
    expect(inState('reserved')).toHaveLength(27);
    expect(inState('waiting_approval')).toHaveLength(0);
    await look();
    expect(inState('reserved')).toHaveLength(30);
    expect(fires().map((fire) => fire.input.issue!.number)).toEqual(Array.from({ length: 33 }, (_, i) => i + 1));
    issues().put(41, { title: 'Stranger', body: '', author: 'stranger' });
    await look();
    expect(fireOf(41).state).toBe('waiting_approval');
  });

  it('is counted before turning on, with what a GitLab cannot show said only there', async () => {
    issues().put(1, { title: 'One', body: '', author: 'friend' });
    issues().put(2, { title: 'Two', body: '', author: 'friend', editors: [999] });
    issues().put(3, { title: 'Three', body: '', author: 'stranger' });
    await make();
    expect((await preview()).issues).toMatchObject({
      unhandled: 3,
      unattended: { count: 1, authors: [{ login: 'friend', count: 1 }], unchecked: 0, movesPartlyHidden: false },
    });
    expect(issues().reads.record).toBe(2);
  });

  it('keeps who was chosen, looked up once, and takes no identity the automation does not hold', async () => {
    await make();
    const made = hub.service.get(automationId);
    const chosen = made.target.kind === 'issues' ? made.target.allowedAuthors : [];
    expect(chosen).toMatchObject([{ provider: 'github', host: 'github.com', kind: 'user', login: 'friend' }]);
    issues().leave('friend');
    issues().user('friend');
    const updated = await hub.service.update(automationId, { ...settings(chosen), serverName: null, baseBranch: null, rev: 1 }, OPERATOR_PRINCIPAL);
    expect(updated.target).toMatchObject({ allowedAuthors: chosen });
    const forged = [{ ...chosen[0], userId: 4242 }];
    await expect(hub.service.update(automationId, { ...settings(forged), serverName: null, baseBranch: null, rev: 2 }, OPERATOR_PRINCIPAL))
      .rejects.toMatchObject({ code: 'invalid_automation', details: { fields: [{ code: 'author_not_chosen' }] } });
    await expect(make(['nobody'])).rejects.toMatchObject({ details: { fields: [{ code: 'author_not_found' }] } });
  });
});

describe('the watch over allowed authors', { timeout: 180_000 }, () => {
  it('takes the oldest at a scheduled time without a person', async () => {
    automationId = (await hub.service.create({
      ...settings([{ login: 'friend' }]),
      trigger: { kind: 'schedule', days: 'daily', times: ['09:00'], timeZone: 'Asia/Tokyo' },
    }, OPERATOR_PRINCIPAL)).id;
    await enable();
    issues().put(5, { title: 'Five', body: '', author: 'friend' });
    issues().put(4, { title: 'Four', body: '', author: 'friend' });
    world.now += 24 * 60 * MINUTE;
    await hub.parts.watch.look();
    await reaches(4, 'started');
    expect(fires()).toHaveLength(1);
  });

  it('reads no record again for one that found no room to be asked about', async () => {
    await on();
    for (let number = 1; number <= 25; number += 1) issues().put(number, { title: `${number}`, body: '', author: 'friend', editors: [999] });
    await look();
    expect(inState('waiting_approval')).toHaveLength(20);
    const read = issues().reads.record;
    await look();
    expect(issues().reads.record).toBe(read);
  });

  it('stops reading records and holds the reads once the provider asks to be left alone', async () => {
    await on();
    for (let number = 1; number <= 3; number += 1) issues().put(number, { title: `${number}`, body: '', author: 'friend' });
    issues().recordFailure = new GitProviderHttpError('GraphQL refused', 429, 60 * MINUTE);
    await look();
    expect(issues().reads.record).toBe(1);
    expect(fires().map((fire) => [fire.input.issue!.number, fire.reason])).toEqual([[1, 'history_unreadable']]);
    expect(hub.parts.issues.readState(automationId).retryAt).toBe(new Date(world.now + 60 * MINUTE).toISOString());
    issues().recordFailure = null;
    world.now += 61 * MINUTE;
    await hub.parts.watch.look();
    await until(() => inState('started').length === 2, 'the rest to start', 60_000);
  });

  it('is refused over every issue of a public repository, whoever is allowed', async () => {
    issues().isPublic = true;
    const body = settings([{ login: 'friend' }]);
    await expect(hub.service.create({ ...body, target: { ...body.target, labels: [] } }, OPERATOR_PRINCIPAL))
      .rejects.toMatchObject({ details: { fields: [{ code: 'public_repository_needs_label' }] } });
  });
});

const tryPreview = async (subject: object): Promise<AutomationTrialPreview> => (await post('/trial/preview', subject)).json();
async function tryIssue(subject: { issue: number } | { rerunOf: number }) {
  const { fingerprint, problems } = await tryPreview(subject);
  expect(problems).toEqual([]);
  return post('/trial', { ...subject, fingerprint, requestId: randomUUID() });
}

describe('trying an issue', { timeout: 180_000 }, () => {
  it('shows the whole text and runs exactly it, without taking the issue', async () => {
    await on([]);
    issues().put(1, { title: 'One', body: 'all of it', state: 'closed', labels: ['bug'], author: 'stranger' });
    const shown = await tryPreview({ issue: 1 });
    expect(shown.issue).toMatchObject({ number: 1, text: '#1 One\n\nall of it', author: 'stranger', notes: ['closed', 'label_missing'] });
    const requestId = randomUUID();
    const body = { issue: 1, fingerprint: shown.fingerprint, requestId };
    const started = await post('/trial', body);
    expect(started.statusCode, started.body).toBe(201);
    expect((await post('/trial', body)).json().fire.id).toBe(started.json().fire.id);
    expect((await post('/trial', { ...body, issue: 2 })).json()).toMatchObject({ code: 'id_reused' });
    await reaches(1, 'started');
    expect(requests()).toEqual(['#1 One\n\nall of it']);
    expect(seen()).toEqual([]);
  });

  it('refuses another text than was shown, a pull request and words that change the subject', async () => {
    await on([]);
    issues().put(1, { title: 'One', body: '', state: 'open' });
    issues().put(2, { title: 'PR', body: '', isPullRequest: true });
    const { fingerprint } = await tryPreview({ issue: 1 });
    issues().edit(1, { body: 'something else' });
    expect((await post('/trial', { issue: 1, fingerprint, requestId: randomUUID() })).json()).toMatchObject({
      code: 'workflow_changed', preview: { issue: { text: '#1 One\n\nsomething else' } },
    });
    expect((await post('/trial/preview', { issue: 2 })).json()).toMatchObject({ code: 'not_an_issue' });
    expect((await post('/trial/preview', { issue: 9 })).json()).toMatchObject({ code: 'issue_not_found' });
    expect((await post('/trial/preview', { issue: 1, request: 'do' })).json()).toMatchObject({ code: 'one_subject_only' });
  });

  it('holds the issue\'s own fire back until it is over, goes on when the automation goes off and counts no failure', async () => {
    await on();
    issues().put(1, { title: 'One', body: '', author: 'friend', labels: ['bug'] });
    expect((await tryIssue({ issue: 1 })).statusCode).toBe(201);
    await reaches(1, 'started');
    const trial = fireOf(1);
    issues().edit(1, { labels: ['ready'] });
    await look();
    const due = () => fires().find((fire) => fire.kind === 'due')!;
    await until(() => due().reason === 'trial_running', 'the fire to wait for the trial', 60_000);
    expect(due().state).toBe('reserved');
    expect((await post('/trial/preview', { issue: 1 })).json()).toMatchObject({ code: 'issue_has_open_fire', fire: { number: 1 } });
    await starter.stop(trial.childThreadId!, trial.runId!);
    await hub.parts.runner.recover();
    await until(() => due().state === 'started', 'the fire to start', 60_000);
    expect(harness.db.prepare('SELECT failures FROM automations').pluck().get()).toBe(0);
  });

  it('runs again an ended fire\'s issue on what it says now, on a subthread of its own', async () => {
    await on();
    issues().put(1, { title: 'One', body: 'first', author: 'friend' });
    await look();
    await reaches(1, 'started');
    const first = fireOf(1);
    expect((await post('/trial/preview', { rerunOf: first.id })).json()).toMatchObject({ code: 'fire_not_ended' });
    await stopRun(1);
    issues().rewrite(1, 'colleague', { body: 'second' });
    const shown = await tryPreview({ rerunOf: first.id });
    expect(shown.issue!.text).toBe('#1 One\n\nsecond');
    const again = await post('/trial', { rerunOf: first.id, fingerprint: shown.fingerprint, requestId: randomUUID() });
    expect(again.statusCode, again.body).toBe(201);
    await reaches(1, 'started');
    expect(fireOf(1)).toMatchObject({ kind: 'trial', rerunOf: first.id, unattendedAuthorId: null });
    expect(fireOf(1).childThreadId).not.toBe(first.childThreadId);
    expect(threads.find(first.childThreadId!)!.archivedAt).toBeNull();
    expect(seen()).toEqual([key(1)]);
  });
});

describe('what was left of the reads', { timeout: 180_000 }, () => {
  it('holds the reads as asked when the second asking of the visibility is refused', async () => {
    automationId = (await hub.service.create(
      { ...settings([]), target: { kind: 'issues', repositoryId, labels: [], allowedAuthors: [] } }, OPERATOR_PRINCIPAL,
    )).id;
    await enable();
    issues().put(1, { title: 'One', body: '' });
    await look();
    vi.spyOn(issues(), 'isPublicRepository').mockResolvedValueOnce(false)
      .mockRejectedValue(new GitProviderHttpError('GitHub API 429', 429, 60 * MINUTE));
    const source = automationFireSource({
      fires: hub.parts.fires, automations: hub.parts.automations, approval: hub.parts.approval, preview: hub.preview, warn: () => undefined,
    });
    const item = String(fireOf(1).id);
    await source.answer(item, { rev: source.read(item)!.rev, answer: { action: 'start' }, answerId: 'a', actor: OPERATOR_PRINCIPAL });
    await says(1, 'issue_unreadable');
    expect(hub.parts.issues.readState(automationId).retryAt).toBe(new Date(world.now + 60 * MINUTE).toISOString());
  });

  it('starts over from the first page when the page it goes on from cannot be read', async () => {
    issues().pageSize = 1;
    for (let number = 1; number <= 3; number += 1) issues().put(number, { title: `${number}`, body: '' });
    await on([]);
    issues().put(4, { title: '4', body: '' });
    const asked: number[] = [];
    issues().onRead = (what, page) => {
      if (what !== 'list') return;
      asked.push(page);
      if (page === 3) throw new TypeError('fetch failed');
    };
    await look();
    await look();
    hub.parts.issues.noteRead(automationId, new Date(world.now).toISOString());
    await look();
    expect(asked).toEqual([1, 2, 3, 3, 1, 2, 3]);
  });
});

/** The server has no room while `full` answers true. */
function noRoom(full: () => boolean): void {
  const launch = starter.startFromSnapshot.bind(starter);
  vi.spyOn(starter, 'startFromSnapshot').mockImplementation(async (...args) => {
    if (full()) {
      throw new ResourceExhaustedError('local', {
        ok: false, memAvailablePercent: 1, memAvailablePercentMin: 10, loadPerCore: 0, loadPerCoreMax: 2, reasons: [], skipped: null,
      });
    }
    return launch(...args);
  });
}

describe('found in review', { timeout: 180_000 }, () => {
  it('comes to a later issue through reads that are cut, with no room for those before it', async () => {
    await on();
    issues().pageSize = 1;
    for (let number = 1; number <= 25; number += 1) issues().put(number, { title: `${number}`, body: '', author: 'stranger' });
    await look();
    expect(inState('waiting_approval')).toHaveLength(20);
    issues().put(30, { title: '30', body: '', author: 'friend' });
    let served = 0;
    issues().onRead = (what) => {
      if (what !== 'list') return;
      served += 1;
      if (served % 3 === 0) throw new DOMException('timed out', 'TimeoutError');
    };
    for (let looks = 0; looks < 20 && !fires().some((fire) => fire.input.issue!.number === 30); looks += 1) await look();
    await reaches(30, 'started');
    // With room again it goes back to what it left.
    issues().onRead = null;
    const source = automationFireSource({
      fires: hub.parts.fires, automations: hub.parts.automations, approval: hub.parts.approval, preview: hub.preview, warn: () => undefined,
    });
    const item = String(fireOf(1).id);
    await source.answer(item, { rev: source.read(item)!.rev, answer: { action: 'decline' }, answerId: 'no', actor: OPERATOR_PRINCIPAL });
    await look();
    expect(fireOf(21).state).toBe('waiting_approval');
  });

  it('keeps asking about one that changed when 20 already wait, and adds none that needs a person', async () => {
    await on(['friend'], 1);
    for (let number = 1; number <= 20; number += 1) issues().put(number, { title: `${number}`, body: '', author: 'stranger' });
    await look();
    const source = automationFireSource({
      fires: hub.parts.fires, automations: hub.parts.automations, approval: hub.parts.approval, preview: hub.preview, warn: () => undefined,
    });
    const start = async (number: number) => {
      const item = String(fireOf(number).id);
      await source.answer(item, { rev: source.read(item)!.rev, answer: { action: 'start' }, answerId: `a${number}`, actor: OPERATOR_PRINCIPAL });
    };
    await start(1);
    await reaches(1, 'started');
    await start(2);
    await says(2, 'busy');
    issues().put(21, { title: '21', body: '', author: 'stranger' });
    issues().put(22, { title: '22', body: '', author: 'stranger' });
    await look();
    issues().edit(2, { body: 'changed' });
    await stopRun(1);
    await hub.parts.runner.recover();
    await reaches(2, 'waiting_approval');
    expect(inState('waiting_approval')).toHaveLength(21);
    issues().put(23, { title: '23', body: '', author: 'friend' });
    issues().put(24, { title: '24', body: '', author: 'stranger' });
    await look();
    expect(inState('waiting_approval')).toHaveLength(21);
    expect(fires().map((fire) => fire.input.issue!.number)).not.toContain(24);
    await reaches(23, 'started');
  });

  it('waits for room however long, on the same subthread, with only the oldest asking', async () => {
    await on();
    let full = true;
    noRoom(() => full);
    issues().put(1, { title: 'One', body: '', author: 'friend' });
    issues().put(2, { title: 'Two', body: '', author: 'friend' });
    await look();
    await says(1, 'insufficient_resources');
    await says(2, 'insufficient_resources');
    const child = fireOf(1).childThreadId;
    const asked = issues().reads.get;
    world.now += 60 * MINUTE;
    await hub.parts.runner.recover();
    expect(fireOf(1)).toMatchObject({ state: 'reserved', childThreadId: child });
    expect(issues().reads.get - asked).toBe(1);
    full = false;
    await hub.parts.runner.recover();
    await reaches(1, 'started');
    await hub.parts.runner.recover();
    await reaches(2, 'started');
    expect(fireOf(1).childThreadId).toBe(child);
  });

  it('cancels one that waits for room when its issue is closed', async () => {
    await on();
    noRoom(() => true);
    issues().put(1, { title: 'One', body: '', author: 'friend' });
    await look();
    await says(1, 'insufficient_resources');
    issues().edit(1, { state: 'closed' });
    await hub.parts.runner.recover();
    await reaches(1, 'cancelled');
    expect(fireOf(1).reason).toBe('issue_closed');
  });

  it('gives back the issue of a rerun that no run was made of, and keeps one dealt with before', async () => {
    await on([]);
    issues().put(1, { title: 'One', body: '' });
    issues().put(2, { title: 'Two', body: '' });
    await look();
    const source = automationFireSource({
      fires: hub.parts.fires, automations: hub.parts.automations, approval: hub.parts.approval, preview: hub.preview, warn: () => undefined,
    });
    const item = String(fireOf(1).id);
    await source.answer(item, { rev: source.read(item)!.rev, answer: { action: 'decline' }, answerId: 'no', actor: OPERATOR_PRINCIPAL });
    // #2 never ran and is not dealt with: turning off gives it back.
    await hub.service.disable(automationId, 'keep', OPERATOR_PRINCIPAL);
    expect(seen()).toEqual([key(1)]);
    noRoom(() => true);
    for (const number of [1, 2]) {
      expect((await tryIssue({ rerunOf: fireOf(number).id })).statusCode).toBe(201);
      await hub.service.cancelFire(automationId, fireOf(number).id, OPERATOR_PRINCIPAL);
    }
    expect(seen()).toEqual([key(1)]);
  });

  it('records which issue was approved by a try, without its words', async () => {
    await on([]);
    issues().put(1, { title: 'One', body: 'the secret plan' });
    await tryIssue({ issue: 1 });
    expect(audited('automation.trial_started')).toMatchObject([{ detail: { issue: 1, fireId: fireOf(1).id, rerunOf: null } }]);
    expect(JSON.stringify(world.audited)).not.toContain('the secret plan');
  });

  it('does not take what was shown of another host, to try or to run again', async () => {
    await on([]);
    issues().put(1, { title: 'One', body: '' });
    await tryIssue({ issue: 1 });
    await reaches(1, 'started');
    await stopRun(1);
    const { fingerprint } = await tryPreview({ issue: 1 });
    harness.db.prepare("UPDATE project_repositories SET url = 'https://git.example.test/owner/repo' WHERE id = ?").run(repositoryId);
    expect((await post('/trial', { issue: 1, fingerprint, requestId: randomUUID() })).json()).toMatchObject({ code: 'workflow_changed' });
    expect((await post('/trial/preview', { rerunOf: fireOf(1).id })).json()).toMatchObject({ code: 'repository_changed' });
  });
});

/** The same numbers in every run of the test. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

describe('in any order', { timeout: 600_000 }, () => {
  it.each([3, 17, 92])('hands no run a text another than the allowed author wrote (seed %i)', async (seed) => {
    const next = random(seed);
    await on(['friend'], 3);
    let count = 0;
    let version = 0;
    /** A text of someone who is not allowed says so. */
    const textOf = (writer: string) => `${writer === 'friend' ? 'mine' : 'FOREIGN'} ${version += 1}`;
    const writer = () => (next(2) === 0 ? 'friend' : 'colleague');
    const some = () => 1 + next(count);
    const put = () => {
      const author = next(3) === 0 ? 'stranger' : 'friend';
      issues().put(count += 1, { title: `T${count}`, body: textOf(author), author });
    };
    const rewrite = () => {
      const by = writer();
      issues().rewrite(some(), by, { body: textOf(by) });
    };
    /** Stops one run and takes up what that makes room for. */
    const finishOne = async () => {
      const running = inState('started')[0];
      if (running) await starter.stop(running.childThreadId!, running.runId!);
      await hub.parts.runner.recover();
    };
    /** Rewritten before the hub has seen it. */
    const putAndRewrite = () => {
      put();
      const by = writer();
      issues().rewrite(count, by, { body: textOf(by) });
    };
    const steps: Array<() => unknown> = [
      put, putAndRewrite, rewrite, rewrite,
      () => issues().edit(some(), { state: next(2) === 0 ? 'open' : 'closed' }),
      async () => { await hub.service.disable(automationId, 'keep', OPERATOR_PRINCIPAL); await enable(true); },
      async () => { hub = await restartAutomationHub(world, hub); },
      // Rewritten while the hub is reading it.
      () => { issues().onRead = () => { issues().onRead = null; rewrite(); }; },
      finishOne, look, look, look,
    ];
    put();
    for (let step = 0; step < 60; step += 1) await steps[next(steps.length)]();
    issues().onRead = null;
    await look();
    // Every fire that waits for room is brought to its start, or to a person.
    for (let left = 100; left > 0 && (inState('reserved').length > 0 || inState('started').length > 0); left -= 1) await finishOne();
    expect(inState('reserved')).toEqual([]);
    release('plan');
    expect(requests().length).toBeGreaterThan(0);
    expect(requests().filter((request) => request.includes('FOREIGN'))).toEqual([]);
  });
});
