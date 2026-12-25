// What the start screen is told about an agent server that cannot run a conversation.
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixture, destroyFixture, networkOf, startHarness, type Fixture, type Harness } from './testing/sessionHarness';

vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

async function begin(): Promise<void> {
  fixture = createFixture();
  hub = await startHarness(fixture);
}

describe('whether a server can run a conversation', () => {
  it('can, when the agent answers and no hooks are in the way', async () => {
    await begin();
    await expect(hub.sessions.assertServerReady('local')).resolves.toBeUndefined();
  });

  it('cannot while the server cannot be reached', async () => {
    await begin();
    networkOf(fixture).cut();
    await expect(hub.sessions.assertServerReady('local')).rejects.toMatchObject({ status: 409, code: 'server_unreachable' });
  });

  it('cannot with hooks older than conversations', async () => {
    await begin();
    const hooks = path.join(fixture.root, '.azito', 'harness', 'hooks');
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(path.join(hooks, 'azito-activity.sh'), 'echo');
    await expect(hub.sessions.assertServerReady('local')).rejects.toMatchObject({ code: 'harness_outdated' });
  });
});
