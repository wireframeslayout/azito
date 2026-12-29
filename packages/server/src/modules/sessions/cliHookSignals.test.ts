// The conversation a CLI window says it is in (at its start, and after /clear), for windows on every kind of host.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { HookHub, MISAO_PANES, type HookedPane } from './testing/cliHooks';
import { createFixture, destroyFixture, openDb, type Fixture } from './testing/sessionHarness';

const HOSTS = [
  { host: 'the hub', serverName: 'local', configDir: '/home/u/.claude' },
  { host: 'a Linux agent', serverName: 'box', platform: 'linux', configDir: '/home/u/.claude' },
  { host: 'a Windows agent', serverName: 'box', platform: 'win32', configDir: 'C:\\Users\\u name\\.claude' },
] as const;

let fixture: Fixture;
let db: ReturnType<typeof openDb>;
let hub: HookHub;
beforeEach(() => {
  fixture = createFixture();
  db = openDb(fixture);
  db.prepare("INSERT INTO servers (name, type, host, host_platform, host_arch) VALUES ('box', 'agent', '127.0.0.1', 'linux', 'x64')").run();
  hub = new HookHub(db);
});
afterEach(async () => {
  vi.useRealTimers();
  hub.stop();
  db.close();
  await destroyFixture(fixture);
});

describe.each(HOSTS.flatMap((on) => (['tmux', 'misao'] as const).map((mux) => ({ ...on, mux }))))('a $mux CLI window on $host', (on) => {
  const windows = () => new SqliteWindowRepository(db);
  const sessions = () => new SqliteSessionRepository(db);
  const [FIRST, SECOND] = on.mux === 'tmux' ? ['%1', '%2'] : MISAO_PANES;

  function openWindow(name = 'w'): number {
    if ('platform' in on) db.prepare("UPDATE servers SET host_platform = ? WHERE name = 'box'").run(on.platform);
    return windows().add({
      ownerType: 'project', projectId: 1, taskId: null, serverName: on.serverName, tmuxTarget: `g2-chat:${name}`,
      muxRef: { kind: 'tmux', workspace: 'g2-chat', window: name }, label: 'chat', isPrimary: false, windowType: 'agent',
      workerType: 'claude', workerModel: null, agentSessionId: randomUUID(), launchCommand: null, workingDirectory: '/work',
      paneLayout: null, sleeping: false,
    });
  }

  function heldByCli(windowId: number | null): number {
    const { id } = sessions().create({
      projectId: 1, taskId: null, serverName: on.serverName, harness: 'claude', harnessSessionId: randomUUID(), cwd: '/work', configDir: null,
      model: null, effort: null, permissionMode: 'default',
    });
    sessions().setOwner(id, 'cli', 'w');
    if (windowId !== null) sessions().setWindow(id, windowId);
    return id;
  }

  const knows = (handle: string, windowId: number, ordinal = 1) => hub.panes.set(
    handle, { windowId, ordinal, tmuxTarget: windows().findById(windowId)!.tmuxTarget } as never,
  );
  const pane = (handle: string): HookedPane => (on.mux === 'tmux'
    ? { mux: 'tmux', serverName: on.serverName, sessionName: 'g2-chat', windowName: 'w', paneHandle: handle, paneIndex: handle === SECOND ? 1 : 0 }
    : { mux: 'misao', serverName: on.serverName, paneHandle: handle });
  const start = (handle: string, sessionId: string, at?: number) => hub.sessionStart(pane(handle), { sessionId, configDir: on.configDir, ...(at ? { at } : {}) });
  const recorded = (id: number) => { const { cliSessionId, cliConfigDir } = sessions().find(id)!; return { cliSessionId, cliConfigDir }; };
  const nothing = { cliSessionId: null, cliConfigDir: null };

  it('records the conversation and its folder, and follows a /clear', async () => {
    const windowId = openWindow();
    const id = heldByCli(windowId);
    knows(FIRST, windowId);
    await start(FIRST, randomUUID());
    const cleared = randomUUID();
    await start(FIRST, cleared);
    expect(recorded(id)).toEqual({ cliSessionId: cleared, cliConfigDir: on.configDir });
  });

  it('takes nothing from a second pane, also before the first one spoke', async () => {
    const windowId = openWindow();
    const id = heldByCli(windowId);
    knows(FIRST, windowId);
    knows(SECOND, windowId, 2);
    await start(SECOND, randomUUID());
    expect(recorded(id)).toEqual(nothing);
    const own = randomUUID();
    await start(FIRST, own);
    await start(SECOND, randomUUID());
    expect(recorded(id)).toEqual({ cliSessionId: own, cliConfigDir: on.configDir });
  });

  // A pane no mux knows, under the window's own names, and a pane of another window: names alone do not say whose a start is.
  it('takes nothing from a pane that is not the window\'s', async () => {
    const windowId = openWindow();
    const id = heldByCli(windowId);
    await start(SECOND, randomUUID());
    expect(recorded(id)).toEqual(nothing);
    knows(SECOND, openWindow('other'));
    await start(SECOND, randomUUID());
    expect(recorded(id)).toEqual(nothing);
  });

  it('keeps the newer of two starts that arrive the other way round', async () => {
    const windowId = openWindow();
    const id = heldByCli(windowId);
    knows(FIRST, windowId);
    const [first, cleared] = [randomUUID(), randomUUID()];
    await start(FIRST, cleared, 2000);
    await start(FIRST, first, 1000);
    expect(recorded(id)).toEqual({ cliSessionId: cleared, cliConfigDir: on.configDir });
  });

  it('records a start that came before its window was written down', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const id = heldByCli(null);
    const own = randomUUID();
    await start(FIRST, own);
    const windowId = openWindow();
    sessions().setWindow(id, windowId);
    knows(FIRST, windowId);
    await vi.advanceTimersByTimeAsync(1100);
    expect(recorded(id)).toEqual({ cliSessionId: own, cliConfigDir: on.configDir });
  });

  // What may be this conversation's and was never placed must not leave it as it was.
  it('takes the conversation as not known when a start stays unplaced', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const windowId = openWindow();
    const id = heldByCli(windowId);
    knows(FIRST, windowId);
    const own = randomUUID();
    await start(FIRST, own);
    hub.panes.delete(FIRST);
    await start(FIRST, randomUUID());
    expect(await hub.starts.settle(on.serverName)).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(recorded(id)).toEqual({ cliSessionId: own, cliConfigDir: null });
  });

  it('writes nothing for a pane that went while it was being looked for', async () => {
    const windowId = openWindow();
    const id = heldByCli(windowId);
    knows(FIRST, windowId);
    hub.located = () => { hub.panes.delete(FIRST); };
    await start(FIRST, randomUUID());
    expect(recorded(id)).toEqual(nothing);
  });

  // An ordinary claude of the same server: asked for once, and never held against a conversation.
  it('stops at once for a pane that is not of the chats', async () => {
    const id = heldByCli(openWindow());
    let asked = 0;
    hub.located = () => { asked += 1; };
    knows(FIRST, openWindow('other'));
    hub.workspaces.set(FIRST, 'azito');
    await start(FIRST, randomUUID());
    expect(await hub.starts.settle(on.serverName)).toBe(true);
    expect(asked).toBe(1);
    expect(recorded(id)).toEqual(nothing);
  });

  // The lookup was answered from the panes the window had before.
  it('writes nothing for a window made again while its pane was looked up', async () => {
    const windowId = openWindow();
    const id = heldByCli(windowId);
    knows(FIRST, windowId);
    let asked = 0;
    hub.located = () => { if (++asked === 2) hub.starts.remade(windowId); };
    await start(FIRST, randomUUID());
    expect(recorded(id)).toEqual(nothing);
  });

  // A window made again has other panes: the late word of the earlier one is of no pane any more.
  it('takes nothing late from a pane of the window as it was before', async () => {
    const windowId = openWindow();
    const id = heldByCli(windowId);
    knows(SECOND, windowId);
    const own = randomUUID();
    await start(SECOND, own);
    hub.panes.delete(FIRST);
    await start(FIRST, randomUUID(), Date.now() + 5000);
    expect(recorded(id)).toEqual({ cliSessionId: own, cliConfigDir: on.configDir });
  });
});

// Only a conversation's window takes a folder from a machine that is not this one: others are started again from what they hold.
describe.each(HOSTS)('a window of no conversation on $host', (on) => {
  it('is recorded as before', async () => {
    const windows = new SqliteWindowRepository(db);
    const windowId = windows.add({
      ownerType: 'project', projectId: 1, taskId: null, serverName: on.serverName, tmuxTarget: 'g2-chat:w',
      muxRef: { kind: 'tmux', workspace: 'g2-chat', window: 'w' }, label: 'w', isPrimary: false, windowType: 'agent',
      workerType: 'claude', workerModel: null, agentSessionId: randomUUID(), launchCommand: null, workingDirectory: '/work',
      paneLayout: null, sleeping: false,
    });
    const next = randomUUID();
    hub.panes.set('%9', { windowId, ordinal: 1, tmuxTarget: 'g2-chat:w' } as never);
    await hub.sessionStart({ mux: 'tmux', serverName: on.serverName, sessionName: 'g2-chat', windowName: 'w', paneHandle: '%9' }, { sessionId: next, configDir: on.configDir });
    expect(windows.findById(windowId)).toMatchObject({ agentSessionId: next });
    if (on.serverName !== 'local') expect(windows.findById(windowId)).toMatchObject({ claudeConfigDir: null });
  });
});
