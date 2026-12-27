// The hub or the runner is really killed around sending, writing down and receiving. In every case: claude is handed the
// message at most once, and the turn ends completed, or broken for the user to decide. Never lost, never left open.
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, deliveries, destroyFixture, fakeLog, newConversation, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

const tsx = pathToFileURL(require.resolve('tsx')).href;
// Each test starts real processes; on a busy machine that takes well over the default timeout.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
let session: number;

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture);
  session = await newConversation(hub.sessions, fixture);
});

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

const turns = () => hub.sessions.service.detail(session).turns;
const state = () => turns().at(-1)?.state;

/** Sends from a hub process that is killed at `step`, then starts a hub again. */
async function sendFromDyingHub(step: string, id: string, text: string): Promise<void> {
  hub.close();
  const role = path.join(__dirname, 'testing/hubRole.ts');
  const child = spawn(process.execPath, ['--import', tsx, role, JSON.stringify(fixture), String(session), id, text, step], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const signal = await new Promise((resolve) => child.on('exit', (_code, sig) => resolve(sig)));
  expect(signal, stderr).toBe('SIGKILL');
  hub = await startHarness(fixture);
}

describe('the hub is killed', () => {
  it('before the message is written down: nothing happened, and the same ID is accepted once when sent again', async () => {
    const id = randomUUID();
    await sendFromDyingHub('beforeRecord', id, 'hi');
    expect(turns()).toEqual([]);
    expect(deliveries(fixture, id)).toBe(0);
    await hub.sessions.service.send(session, { id, text: 'hi', kind: 'typed' });
    await until(() => state() === 'completed', 'the turn');
    expect(deliveries(fixture, id)).toBe(1);
  });

  it.each(['afterRecord', 'afterSent', 'afterWrite', 'afterReceipt'])('%s: it is delivered once after the restart', async (step) => {
    const id = randomUUID();
    await sendFromDyingHub(step, id, 'hi');
    await until(() => state() === 'completed', `the turn (${state()} ${turns().at(-1)?.reason})`);
    expect(turns()).toHaveLength(1);
    expect(deliveries(fixture, id)).toBe(1);
    expect((await hub.sessions.service.send(session, { id, text: 'hi', kind: 'typed' })).duplicate).toBe(true);
    expect(deliveries(fixture, id)).toBe(1);
  });

  it('while the agent works: the work goes on and the end is recorded by the next hub', async () => {
    const id = randomUUID();
    const release = path.join(fixture.root, 'release');
    await sendFromDyingHub('working', id, `hold:${release}`);
    expect(['accepted', 'running']).toContain(state());
    fs.writeFileSync(release, '');
    await until(() => state() === 'completed', 'the turn');
    expect(deliveries(fixture, id)).toBe(1);
    expect(fakeLog(fixture).filter((entry) => entry.start)).toHaveLength(1);
  });

  it('while the agent works and it finishes before a hub is back: nothing is lost', async () => {
    const id = randomUUID();
    const release = path.join(fixture.root, 'release');
    await sendFromDyingHub('working', id, `hold:${release}`);
    hub.close();
    fs.writeFileSync(release, '');
    await until(() => outputContains('"state":"completed"'), 'the runner to write the end');
    hub = await startHarness(fixture);
    await until(() => state() === 'completed', 'the turn');
  });
});

function outputContains(text: string): boolean {
  const file = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1', 'output.jsonl');
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(text);
}

describe('the runner is killed', () => {
  beforeEach(async () => {
    hub.close();
    hub = await startHarness(fixture, { crashableRunner: true });
  });

  async function sendWithRunnerDyingAt(step: string): Promise<string> {
    const id = randomUUID();
    fs.writeFileSync(path.join(fixture.root, 'crash-runner'), step);
    await hub.sessions.service.send(session, { id, text: 'hi', kind: 'typed' });
    await until(() => !['accepted', 'running'].includes(state()!), `the turn after ${step}`);
    expect(fs.existsSync(path.join(fixture.root, 'crash-runner'))).toBe(false);
    return id;
  }

  it('before it took the message: a new runner gets it, once', async () => {
    const id = await sendWithRunnerDyingAt('beforeAccept');
    expect(state()).toBe('completed');
    expect(deliveries(fixture, id)).toBe(1);
  });

  it.each([
    ['accepted', 'delivery_unknown', 0],
    ['written', 'delivery_unknown', 1],
    ['delivered', 'runner_lost', 1],
    ['beforeReceipt', 'runner_lost', 1],
  ])('%s: broken, and never sent again by itself', async (step, reason, atMost) => {
    const id = await sendWithRunnerDyingAt(step);
    // `completed` is possible only if the runner recorded the end before it died.
    expect(turns().at(-1)).toMatchObject({ state: 'broken', resolution: null });
    expect(turns().at(-1)!.reason).toContain(reason);
    expect(deliveries(fixture, id)).toBeLessThanOrEqual(atMost);
    expect(hub.sessions.service.detail(session).session.activity).toBe('needs_resolution');
    await expect(hub.sessions.service.send(session, { id: randomUUID(), text: 'next', kind: 'typed' })).rejects.toMatchObject({ code: 'needs_resolution' });
    expect((await hub.sessions.service.send(session, { id, text: 'hi', kind: 'typed' })).duplicate).toBe(true);
    expect(deliveries(fixture, id)).toBeLessThanOrEqual(atMost);
  });

  it('keeps a continued notice a notice, and still names the chat from the first typed message after it', async () => {
    fs.writeFileSync(path.join(fixture.root, 'crash-runner'), 'accepted');
    const noticeId = randomUUID();
    await hub.sessions.service.send(session, { id: noticeId, text: 'This is a notice from another conversation', kind: 'notice' });
    await until(() => !['accepted', 'running'].includes(state()!), 'the notice turn');
    expect(turns().at(-1)).toMatchObject({ commandId: noticeId, kind: 'notice', state: 'broken' });
    expect(hub.sessions.service.detail(session).session.title).toBeNull();
    const next = randomUUID();
    const continued = await hub.sessions.service.resolve(session, turns()[0].id, { action: 'continue', id: next });
    expect(continued.turn).toMatchObject({ commandId: next, kind: 'notice' });
    await until(() => state() === 'completed', 'the notice continuation');
    expect(turns().at(-1)).toMatchObject({ commandId: next, kind: 'notice' });
    expect(hub.sessions.service.detail(session).session.title).toBeNull();
    await hub.sessions.service.send(session, { id: randomUUID(), text: 'fix the login\nplease', kind: 'typed' });
    expect(hub.sessions.service.detail(session).session.title).toBe('fix the login');
    await until(() => state() === 'completed', 'the typed turn');
  });

  it('a broken turn is continued with a new message that carries the old one, or ended', async () => {
    await sendWithRunnerDyingAt('accepted');
    const next = randomUUID();
    await hub.sessions.service.resolve(session, turns()[0].id, { action: 'continue', id: next });
    await until(() => state() === 'completed', 'the continuation');
    expect(turns()[0]).toMatchObject({ state: 'broken', resolution: 'continued' });
    expect(fakeLog(fixture).find((entry) => entry.user === next)?.text).toContain('My previous message was:\n\nhi');

    await sendWithRunnerDyingAt('accepted');
    await hub.sessions.service.resolve(session, turns().at(-1)!.id, { action: 'end' });
    expect(hub.sessions.service.detail(session).session.activity).toBe('idle');
  });
});
