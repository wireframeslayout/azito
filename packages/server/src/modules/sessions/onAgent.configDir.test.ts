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
    // Longer than a busy machine takes from a runner's start to its message: a runner idle for that long ends, rightly.
    hub = await startHarness(fixture, { timing: { idleMs: 2000 } });
    const session = await newConversation(hub.sessions, fixture);
    const turn = () => hub.sessions.service.detail(session).turns.at(-1)!.state;
    const finished = () => until(() => !['accepted', 'running'].includes(turn()), 'the turn');
    const send = (text: string) => hub.sessions.service.send(session, { id: randomUUID(), text, kind: 'typed' });
    // Its environment is read while the turn is held: an idle claude may be gone.
    const release = path.join(fixture.root, 'release');
    await send(`hold:${release}`);
    await until(() => turn() === 'running', 'the work');
    const first = runnerRecord(fixture, session);
    expect(fs.readFileSync(`/proc/${first.claudePid}/environ`, 'utf8').split('\0')).toContain(`CLAUDE_CONFIG_DIR=${custom}`);
    fs.writeFileSync(release, '');
    await finished();
    await until(() => !hub.sessions.service.detail(session).session.activity.startsWith('running') && !alive(first.pid), 'the idle runner to end');
    await send('hi');
    await finished();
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
