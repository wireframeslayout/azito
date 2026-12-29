// A conversation a CLI has, of a harness this version has no CLI for (the hub was put back): it comes back to the chat when
// nothing of it is seen to be left, without its record being read.
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { FakeTerminal } from './testing/fakeTerminal';
import {
  createFixture, destroyFixture, newConversation, startHarness, until, type Fixture, type Harness, type HarnessOptions,
} from './testing/sessionHarness';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let terminal: FakeTerminal;
let hub: Harness;
let session: number;
const looked = vi.fn();
const options: HarnessOptions = { terminal: (db, gate) => terminal.build(db, gate), lookingIn: looked };

beforeEach(async () => {
  fixture = createFixture();
  terminal = new FakeTerminal(fixture);
  hub = await startHarness(fixture, options);
  session = await newConversation(hub.sessions, fixture);
  await hub.sessions.handoff.toTerminal(session, false);
  await until(() => terminal.live().length === 1, 'the CLI');
});

afterEach(async () => {
  hub.close();
  terminal.destroy();
  await destroyFixture(fixture);
});

const service = () => hub.sessions.service;
const repo = () => new SqliteSessionRepository(hub.db);
const back = () => hub.sessions.handoff.toChat(session, { end: false, endSeen: null, conversation: null, seen: null });

/** The hub comes up as a version that does not have the harness. */
async function putBack(): Promise<void> {
  hub.db.prepare("UPDATE sessions SET harness = 'other' WHERE id = ?").run(session);
  await hub.sessions.stop();
  hub.db.close();
  hub = await startHarness(fixture, options);
  looked.mockClear();
}

/** The window is closed by hand: the mux answers that there is none, and its CLI has ended. */
async function closeWindow(): Promise<void> {
  terminal.destroy();
  await until(() => terminal.live().length === 0, 'the CLI to end');
}

describe('taking back a conversation whose CLI this version does not have', () => {
  it('goes back to the chat when no window and no process is left, without reading its record', async () => {
    await putBack();
    await closeWindow();
    await back();
    expect(service().detail(session).session).toMatchObject({ owner: 'chat', windowId: null, schedulesUnknown: true, hasTerminal: false });
    expect(looked).not.toHaveBeenCalled();
  });

  it('is refused while the window is there, which is left as it is', async () => {
    await putBack();
    await expect(back()).rejects.toMatchObject({ status: 409, code: 'cli_window_open' });
    expect(terminal.live()).toHaveLength(1);
    expect(repo().find(session)!.owner).toBe('cli');
  });

  it('is refused while the mux cannot say whether the window is there', async () => {
    await putBack();
    terminal.unanswering = true;
    await expect(back()).rejects.toMatchObject({ code: 'cli_window_open' });
    expect(repo().find(session)!.owner).toBe('cli');
  });

  it('is refused while a window of its name is there although the row is gone', async () => {
    await putBack();
    hub.db.prepare('DELETE FROM windows').run();
    await expect(back()).rejects.toMatchObject({ code: 'cli_window_open' });
  });

  it.each(['its own', 'the one the CLI moved to'])('is refused while a process elsewhere has %s conversation open', async (which) => {
    await putBack();
    await closeWindow();
    const theirs = randomUUID();
    if (which !== 'its own') hub.db.prepare('UPDATE sessions SET cli_session_id = ? WHERE id = ?').run(theirs, session);
    const id = which === 'its own' ? repo().find(session)!.harnessSessionId : theirs;
    const other = terminal.startElsewhere(['--resume', id]);
    await until(() => terminal.live().length === 1, 'the other CLI');
    try {
      await expect(back()).rejects.toMatchObject({ code: 'runner_unreachable' });
      expect(repo().find(session)!.owner).toBe('cli');
    } finally {
      other.kill('SIGKILL');
    }
  });

  it('is taken back and archived with its thread', async () => {
    await putBack();
    await closeWindow();
    await hub.sessions.putAway.close(repo().find(session)!.taskId!, { endConversations: true });
    expect(repo().find(session)!.archivedAt).not.toBeNull();
  });
});
