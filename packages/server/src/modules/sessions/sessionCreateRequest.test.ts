// The same request for a conversation sent again, on a real hub part: its answer was lost, or it was sent twice at once.
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, destroyFixture, startHarness, type Fixture, type Harness } from './testing/sessionHarness';
import type { CreateSessionInput } from './SessionService';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture);
  await hub.sessions.service.trust(1, 'local', fixture.project);
});

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

const create = (over: Partial<CreateSessionInput> = {}) => hub.sessions.service.create({
  projectId: 1, serverName: 'local', cwd: null, taskId: null, model: null, effort: null, permissionMode: 'default', ...over,
});
const conversations = () => hub.sessions.service.list({ archived: false }).length;
const threads = () => (hub.db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n;

describe('a request for a conversation sent again', () => {
  it('gets the conversation it made, also with other settings, and makes no thread of its own', async () => {
    const requestId = randomUUID();
    const made = await create({ requestId });
    const again = await create({ requestId, model: 'opus' });
    expect(again.id).toBe(made.id);
    expect([conversations(), threads()]).toEqual([1, 1]);
  });

  it('makes one conversation of two that come at once', async () => {
    const requestId = randomUUID();
    const [first, second] = await Promise.all([create({ requestId }), create({ requestId })]);
    expect(second.id).toBe(first.id);
    expect([conversations(), threads()]).toEqual([1, 1]);
  });

  it('makes another one without an ID, or with another ID', async () => {
    await create();
    await create();
    await create({ requestId: randomUUID() });
    expect(conversations()).toBe(3);
  });

  it('is refused when it names another folder or thread, and told which conversation the ID made', async () => {
    const requestId = randomUUID();
    const made = await create({ requestId });
    for (const other of [{ cwd: fixture.project }, { taskId: made.taskId }]) {
      await expect(create({ requestId, ...other })).rejects.toMatchObject({ status: 409, code: 'id_reused', details: { sessionId: made.id } });
    }
    expect(conversations()).toBe(1);
  });
});
