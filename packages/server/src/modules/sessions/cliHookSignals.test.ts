// The conversation a CLI window says it is in (at its start, and after /clear), for windows on every kind of host.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { postSessionHook } from './testing/cliHooks';
import { createFixture, destroyFixture, openDb, type Fixture } from './testing/sessionHarness';

const PANE = 'p_0123456789ABCDEFGHJKMNPQRS';
const HOSTS = [
  { host: 'the hub', serverName: 'local', configDir: '/home/u/.claude' },
  { host: 'a Linux agent', serverName: 'box', platform: 'linux', configDir: '/home/u/.claude' },
  { host: 'a Windows agent', serverName: 'box', platform: 'win32', configDir: 'C:\\Users\\u name\\.claude' },
] as const;

let fixture: Fixture;
let db: ReturnType<typeof openDb>;
beforeEach(() => {
  fixture = createFixture();
  db = openDb(fixture);
  db.prepare("INSERT INTO servers (name, type, host, host_platform, host_arch) VALUES ('box', 'agent', '127.0.0.1', 'linux', 'x64')").run();
});
afterEach(async () => {
  db.close();
  await destroyFixture(fixture);
});

describe.each(HOSTS)('a CLI window on $host', (on) => {
  const windows = () => new SqliteWindowRepository(db);
  const sessions = () => new SqliteSessionRepository(db);

  function openWindow(): number {
    if ('platform' in on) db.prepare("UPDATE servers SET host_platform = ? WHERE name = 'box'").run(on.platform);
    return windows().add({
      ownerType: 'project', projectId: 1, taskId: null, serverName: on.serverName, tmuxTarget: 'g2-chat:w',
      muxRef: { kind: 'tmux', workspace: 'g2-chat', window: 'w' }, label: 'chat', isPrimary: false, windowType: 'agent',
      workerType: 'claude', workerModel: null, agentSessionId: randomUUID(), launchCommand: null, workingDirectory: '/work',
      paneLayout: null, sleeping: false,
    });
  }

  function heldByCli(windowId: number): number {
    const { id: sessionId } = sessions().create({
      projectId: 1, taskId: null, serverName: on.serverName, harnessSessionId: randomUUID(), cwd: '/work', configDir: null,
      model: null, effort: null, permissionMode: 'default',
    });
    sessions().setOwner(sessionId, 'cli', 'w');
    sessions().setWindow(sessionId, windowId);
    return sessionId;
  }

  const byTmux = { serverName: on.serverName, sessionName: 'g2-chat', windowName: 'w' };
  const byMisao = (windowId: number) => ({ serverName: on.serverName, misaoPaneId: PANE, misaoWindow: { tmuxTarget: 'g2-chat:w', windowId, ordinal: 1 } as never });

  it.each(['tmux', 'misao'] as const)('records the conversation and its folder after /clear (%s)', async (mux) => {
    const windowId = openWindow();
    const id = heldByCli(windowId);
    const cleared = randomUUID();
    await postSessionHook(db, mux === 'tmux' ? byTmux : byMisao(windowId), { sessionId: cleared, configDir: on.configDir });
    expect(sessions().find(id)).toMatchObject({ cliSessionId: cleared, cliConfigDir: on.configDir });
  });

  // Only a conversation's window takes a folder from a machine that is not this one: others are started again from what they hold.
  it('leaves a window of no conversation as before', async () => {
    const windowId = openWindow();
    const next = randomUUID();
    await postSessionHook(db, byTmux, { sessionId: next, configDir: on.configDir });
    expect(windows().findById(windowId)).toMatchObject({ agentSessionId: next, claudeConfigDir: null });
  });
});
