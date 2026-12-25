// An agent server whose own environment names another configuration folder: claude is started with it, and the look for its
// conversation goes there too, so a stopped conversation is resumed.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixture, destroyFixture, fakeLog, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
const before = process.env.CLAUDE_CONFIG_DIR;

afterEach(async () => {
  if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = before;
  hub.close();
  await destroyFixture(fixture);
});

describe('the configuration folder of an agent server', () => {
  it('is the one claude is started with and the one looked at before a resume', async () => {
    fixture = createFixture();
    const custom = path.join(fixture.root, 'custom-claude');
    fs.mkdirSync(custom);
    fs.rmSync(path.join(fixture.root, '.claude'), { recursive: true });
    process.env.CLAUDE_CONFIG_DIR = custom;
    hub = await startHarness(fixture, { timing: { idleMs: 300 } });
    const session = await newConversation(hub.sessions, fixture);
    const send = async () => {
      await hub.sessions.service.send(session, { id: randomUUID(), text: 'hi' });
      await until(() => !['accepted', 'running'].includes(hub.sessions.service.detail(session).turns.at(-1)!.state), 'the turn');
    };
    await send();
    const first = runnerRecord(fixture, session);
    expect(fs.readFileSync(`/proc/${first.claudePid}/environ`, 'utf8').split('\0')).toContain(`CLAUDE_CONFIG_DIR=${custom}`);
    await until(() => !hub.sessions.service.detail(session).session.activity.startsWith('running') && !alive(first.pid), 'the idle runner to end');
    await send();
    const starts = fakeLog(fixture).filter((entry) => entry.start).map((entry) => entry.start as string[]);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toContain('--resume');
  });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
