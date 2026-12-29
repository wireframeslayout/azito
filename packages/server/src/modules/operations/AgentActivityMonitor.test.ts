import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AgentActivityMonitor, parseWindowTarget, findLiveWindow } from './AgentActivityMonitor';
import type { PaneHandleResolver } from './PaneHandleResolver';
import type { ProcessActivityProbeEntry } from './AgentActivityMonitor';
import type { ExecuteTaskUseCase } from '../tasks/execution/ExecuteTaskUseCase';
import type { IWindowRepository, Window } from '../windows/Window';
import type { TmuxSession, TmuxPane } from '../tmux/types';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';


type RunningMap = Record<number, Array<{ taskId: number; target: string; serverName: string }>>;

function makeWindow(overrides: Partial<Window>): Window {
  return {
    id: 1,
    ownerType: 'project',
    projectId: 1,
    taskId: null,
    serverName: 'local',
    tmuxTarget: 'azito:agent-1',
    label: 'agent-1',
    labelSource: 'auto',
    isPrimary: false,
    windowType: 'agent',
    workerType: 'claude',
    workerModel: null,
    agentSessionId: null,
    launchCommand: null,
    workingDirectory: null,
    paneLayout: null,
    sleeping: false,
    messagingEnabled: false,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makePane(overrides: Partial<TmuxPane>): TmuxPane {
  return { index: 1, ordinal: 1, command: 'claude', title: '', width: 80, height: 24, active: true, pid: 1, ...overrides };
}

/**
 * Build a listSessions()-shaped fixture: one session, one window, given
 * activity. Defaults to a single foreground pane running `claude` (a
 * non-shell command) so existing tests that only exercise activity-freshness
 * logic are unaffected by the foreground-command condition; pass `panes`
 * explicitly to exercise that condition itself.
 */
function makeSessions(
  sessionName: string,
  windowName: string,
  windowIndex: number,
  activity: number,
  panes: TmuxPane[] = [makePane({})],
): TmuxSession[] {
  return [{
    name: sessionName,
    windowCount: 1,
    attached: false,
    created: 0,
    windows: [{ index: windowIndex, name: windowName, active: true, activity, panes }],
  }];
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function mockRegistry(
  listWorkspaces: ReturnType<typeof vi.fn>,
  captureScreen: ReturnType<typeof vi.fn>,
  resolvePane: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue('resolved-pane'),
): MuxDriverRegistry {
  const listWorkspacesDetailed = async (server: unknown) => ({ workspaces: await (listWorkspaces as (s: unknown) => Promise<unknown>)(server), unavailable: [] });
  return { resolve: () => ({ listWorkspaces, listWorkspacesDetailed, captureScreen, resolvePane }) } as unknown as MuxDriverRegistry;
}

/** A window repository whose rows are whatever `findAll` returns (`findById` reads the same rows). */
function windowRepoOf(findAll: ReturnType<typeof vi.fn>): IWindowRepository {
  const rows = findAll as unknown as () => Window[];
  return { findAll, findById: (id: number) => rows().find((w) => w.id === id) } as unknown as IWindowRepository;
}

describe('AgentActivityMonitor', () => {
  let getRunning: ReturnType<typeof vi.fn>;
  let findAll: ReturnType<typeof vi.fn>;
  let listSessions: ReturnType<typeof vi.fn>;
  let findByName: ReturnType<typeof vi.fn>;
  let emit: ReturnType<typeof vi.fn>;
  let captureScreen: ReturnType<typeof vi.fn>;
  let monitor: AgentActivityMonitor;

  beforeEach(() => {
    getRunning = vi.fn<() => RunningMap>().mockReturnValue({});
    findAll = vi.fn<() => Window[]>().mockReturnValue([]);
    listSessions = vi.fn<() => Promise<TmuxSession[]>>().mockResolvedValue([]);
    // A readable but featureless screen: the screen checks must be able to
    // *succeed* by default, since "could not read the pane" is now a distinct
    // answer that holds the previous state instead of resolving it. Tests that
    // care about the screen build their own client with their own content.
    captureScreen = vi.fn().mockResolvedValue({ stdout: '', stderr: '', code: 0 });
    findByName = vi.fn().mockReturnValue({ name: 'local', type: 'local' } as ServerConfig);
    emit = vi.fn();

    monitor = new AgentActivityMonitor(
      { getRunning } as unknown as ExecuteTaskUseCase,
      windowRepoOf(findAll),
      mockRegistry(listSessions, captureScreen),
      { findByName } as unknown as IServerRepository,
      { emit } as unknown as NotificationBus,
    );
  });

  it('emits agent:activity once when an operation run appears, not again while unchanged', async () => {
    getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });

    await monitor.tick();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({
      type: 'agent:activity',
      payload: { serverName: 'local', target: 'azito:task-10', running: true, source: 'operation', operation: true, taskId: 10, label: undefined },
    });

    await monitor.tick();
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('emits running:false once when a running entry disappears', async () => {
    getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });
    await monitor.tick();
    emit.mockClear();

    getRunning.mockReturnValue({});
    await monitor.tick();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'agent:activity',
      payload: expect.objectContaining({ target: 'azito:task-10', running: false }),
    }));

    await monitor.tick();
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('skips tmux calls entirely when there are no manual candidates', async () => {
    getRunning.mockReturnValue({});
    findAll.mockReturnValue([makeWindow({ windowType: 'terminal', workerType: null })]);

    await monitor.tick();
    expect(listSessions).not.toHaveBeenCalled();
  });

  it('prefers operation source over manual for the same key and skips its tmux call', async () => {
    getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:agent-1', serverName: 'local' }] });
    findAll.mockReturnValue([makeWindow({ serverName: 'local', tmuxTarget: 'azito:agent-1' })]);

    await monitor.tick();
    expect(listSessions).not.toHaveBeenCalled();
    expect(monitor.snapshot()).toEqual([
      expect.objectContaining({ source: 'operation', target: 'azito:agent-1' }),
    ]);
  });

  it('detects a fresh manual agent window as running via live window activity (name match)', async () => {
    // Debounce (START_CONFIRM_ADVANCES=2 within START_WINDOW_TICKS=4):
    // activity must advance twice within the sliding window before it is
    // confirmed running — see the dedicated debounce tests below for the
    // single-advance (focus redraw) case.
    findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
    const base = Math.floor(Date.now() / 1000) - 5;
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base));
    await monitor.tick();
    expect(emit).not.toHaveBeenCalled();

    listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
    await monitor.tick();
    expect(emit).not.toHaveBeenCalled();

    listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2));
    await monitor.tick();
    expect(emit).toHaveBeenCalledWith({
      type: 'agent:activity',
      payload: { serverName: 'local', target: 'azito:agent-1', running: true, source: 'manual', operation: false, taskId: 7, label: 'agent-1', labelSource: 'auto', taskTitle: undefined, workerType: 'claude', windowType: 'agent', paneTitle: '', paneCommand: 'claude', projectId: 1, paneName: 'claude', windowId: 1, status: undefined },
    });
  });

  it('treats a fresh manual agent window with only a shell in the foreground as idle', async () => {
    // Core regression case: focusing a pane and typing (or just the shell
    // prompt) bumps window_activity without an agent actually running there.
    findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
    listSessions.mockResolvedValue(makeSessions(
      'azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 5,
      [makePane({ command: 'bash' })],
    ));

    await monitor.tick();
    expect(emit).not.toHaveBeenCalled();
    expect(monitor.snapshot()).toEqual([]);
  });

  it.each(['cmd.exe', 'CMD.EXE', 'powershell.exe', 'pwsh.exe', 'pwsh'])('treats a fresh manual agent window with only the Windows shell %s in the foreground as idle', async (command) => {
    findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
    listSessions.mockResolvedValue(makeSessions(
      'azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 5,
      [makePane({ command })],
    ));

    await monitor.tick();
    expect(emit).not.toHaveBeenCalled();
    expect(monitor.snapshot()).toEqual([]);
  });

  it('detects a running agent in the specific pane named by the target even when other panes are shells', async () => {
    findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
    const base = Math.floor(Date.now() / 1000) - 5;
    const panes = [makePane({ index: 1, command: 'bash' }), makePane({ index: 2, command: 'claude' })];
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base, panes));
    await monitor.tick();
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1, panes));
    await monitor.tick();
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2, panes));
    await monitor.tick();

    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
    }));
  });

  it('detects a fresh manual agent window as running via index-form target', async () => {
    findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:2' })]);
    const base = Math.floor(Date.now() / 1000) - 5;
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'some-other-name', 2, base));
    await monitor.tick();
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'some-other-name', 2, base + 1));
    await monitor.tick();
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'some-other-name', 2, base + 2));
    await monitor.tick();

    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ target: 'azito:2', running: true, source: 'manual' }),
    }));
  });

  it('detects a window whose name itself ends in .digits (raw spec, no pane stripping)', async () => {
    // Post-migration 068 the DB never stores a trailing `.N` pane suffix,
    // so the stored target is already the plain window name.
    findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
    const base = Math.floor(Date.now() / 1000) - 5;
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base));
    await monitor.tick();
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
    await monitor.tick();
    listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2));
    await monitor.tick();

    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
    }));
  });

  it('does not match a numeric-spec target against a coincidentally numeric window name', async () => {
    // tmux resolves a fully numeric spec as an index; a live window *named* "2"
    // at index 5 must not make the stale index-form target `azito:2` running.
    findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:2' })]);
    listSessions.mockResolvedValue(makeSessions('azito', '2', 5, Math.floor(Date.now() / 1000)));

    await monitor.tick();
    expect(emit).not.toHaveBeenCalled();
    expect(monitor.snapshot()).toEqual([]);
  });

  it('treats a stale windows-table row (window no longer exists in live tmux) as idle', async () => {
    // Core regression case: display-message used to silently answer with the
    // session's active window even when this target's window was gone, which
    // made stale rows look "running" forever. listSessions must not find it.
    findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:gone-window' })]);
    listSessions.mockResolvedValue(makeSessions('azito', 'some-active-window', 9, Math.floor(Date.now() / 1000)));

    await monitor.tick();
    expect(emit).not.toHaveBeenCalled();
    expect(monitor.snapshot()).toEqual([]);
  });

  it('treats a stale manual agent window (activity older than threshold) as idle', async () => {
    findAll.mockReturnValue([makeWindow({})]);
    listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 1, Math.floor(Date.now() / 1000) - 120));

    await monitor.tick();
    expect(emit).not.toHaveBeenCalled();
    expect(monitor.snapshot()).toEqual([]);
  });

  it('treats a failing server query as idle for its candidates without aborting the tick', async () => {
    findAll.mockReturnValue([
      makeWindow({ id: 1, serverName: 'offline-server', tmuxTarget: 'azito:agent-1' }),
      makeWindow({ id: 2, serverName: 'local', tmuxTarget: 'azito:agent-2', label: 'agent-2' }),
    ]);
    findByName.mockImplementation((name: string) => ({ name, type: name === 'local' ? 'local' : 'ssh' }) as ServerConfig);
    let activity = Math.floor(Date.now() / 1000);
    listSessions.mockImplementation(async (server: ServerConfig) => {
      if (server.name === 'offline-server') throw new Error('connection refused');
      return makeSessions('azito', 'agent-2', 1, activity);
    });

    await expect(monitor.tick()).resolves.toBeUndefined();
    expect(emit).not.toHaveBeenCalled();

    activity += 1;
    await expect(monitor.tick()).resolves.toBeUndefined();
    expect(emit).not.toHaveBeenCalled();

    activity += 1;
    await expect(monitor.tick()).resolves.toBeUndefined();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ target: 'azito:agent-2', running: true, source: 'manual' }),
    }));
  });

  it('does not reject when a dependency throws synchronously inside the tick', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    getRunning.mockImplementation(() => { throw new Error('boom'); });

    await expect(monitor.tick()).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalled();

    // The guard must be released so the next tick still runs.
    getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });
    await monitor.tick();
    expect(emit).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('snapshot returns only currently running entries', async () => {
    getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });
    await monitor.tick();

    expect(monitor.snapshot()).toEqual([
      expect.objectContaining({ serverName: 'local', target: 'azito:task-10', running: true }),
    ]);
  });

  describe('manual start debounce (focus-redraw false positive)', () => {
    it('never confirms running when activity advances only once, then stops advancing', async () => {
      // Core regression case: focusing a pane triggers exactly one TUI
      // redraw (one window_activity advance), then nothing — must not emit.
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base));
      await monitor.tick(); // baseline observation, no prior value to compare against

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
      await monitor.tick(); // single advance (the focus redraw) — 1 of 2 required
      expect(emit).not.toHaveBeenCalled();

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
      await monitor.tick(); // activity stops advancing — streak breaks, never confirmed
      expect(emit).not.toHaveBeenCalled();
      expect(monitor.snapshot()).toEqual([]);
    });

    it('confirms running on a later advance even after an intervening tick with no advance (sliding window, not consecutive-only)', async () => {
      // Regression case: a burst-style agent that only writes output every
      // ~10-15s (e.g. tick1 advance, tick2 no advance, tick3 advance) must
      // still be confirmed — the old "N consecutive ticks" rule required
      // every tick to advance and would reset the streak at tick2, never
      // confirming this agent as running.
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base));
      await monitor.tick(); // baseline observation, no prior value to compare against

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
      await monitor.tick(); // tick1: advance — 1 of 2 required
      expect(emit).not.toHaveBeenCalled();

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
      await monitor.tick(); // tick2: no advance — must not reset the window
      expect(emit).not.toHaveBeenCalled();

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2));
      await monitor.tick(); // tick3: advance again — 2 advances within the window, confirmed here
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        payload: expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      }));
    });

    it('does not confirm running when a lone advance ages out of the window before a second advance arrives', async () => {
      // A single advance followed by enough non-advancing ticks to fall out
      // of START_WINDOW_TICKS must be forgotten: a much later second advance
      // is then just a fresh lone advance (1 of 2), not confirmed.
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base));
      await monitor.tick(); // baseline

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
      await monitor.tick(); // lone advance
      expect(emit).not.toHaveBeenCalled();

      // Enough ticks with no further advance for the lone advance to age out
      // of the sliding window (START_WINDOW_TICKS=4).
      for (let i = 0; i < 4; i++) {
        listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
        await monitor.tick();
        expect(emit).not.toHaveBeenCalled();
      }

      // A second advance now — but the first has already expired, so this is
      // effectively a fresh lone advance, still not confirmed.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2));
      await monitor.tick();
      expect(emit).not.toHaveBeenCalled();
      expect(monitor.snapshot()).toEqual([]);
    });

    it('confirms running on the second of two consecutive activity advances', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base));
      await monitor.tick(); // baseline
      expect(emit).not.toHaveBeenCalled();

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
      await monitor.tick(); // 1st consecutive advance — not yet confirmed
      expect(emit).not.toHaveBeenCalled();

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2));
      await monitor.tick(); // 2nd consecutive advance — confirmed running here
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        payload: expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      }));
    });

    it('keeps running while activity stays fresh even without further advances, then ends once stale', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const nowSec = Math.floor(Date.now() / 1000);

      // Confirm running via two consecutive advances (as above).
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, nowSec - 20));
      await monitor.tick();
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, nowSec - 15));
      await monitor.tick();
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, nowSec - 10));
      await monitor.tick();
      emit.mockClear();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true }),
      ]);

      // Activity does not advance further, but is still within the 30s
      // ACTIVITY_THRESHOLD_SEC window — continuation does not re-debounce.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, nowSec - 10));
      await monitor.tick();
      expect(emit).not.toHaveBeenCalled();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true }),
      ]);

      // Now activity is older than the threshold — ends.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, nowSec - 120));
      await monitor.tick();
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        payload: expect.objectContaining({ target: 'azito:agent-1', running: false }),
      }));
      expect(monitor.snapshot()).toEqual([]);
    });

    it('does not confirm manual via a single activity advance right after an operation run ends', async () => {
      // A key running as 'operation' must not ride the manual continuation
      // shortcut once the operation ends: residual pane output (prompt
      // redraw) is a single advance and must be debounced like any new key.
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      getRunning.mockReturnValue({ 5: [{ taskId: 7, target: 'azito:agent-1', serverName: 'local' }] });

      await monitor.tick(); // running as operation
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        payload: expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'operation' }),
      }));
      emit.mockClear();

      // Operation ends; the window is still live with fresh activity.
      getRunning.mockReturnValue({});
      const base = Math.floor(Date.now() / 1000) - 5;
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base));
      await monitor.tick();
      // The operation stop must be emitted — not silently converted to manual.
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        payload: expect.objectContaining({ target: 'azito:agent-1', running: false, source: 'operation' }),
      }));
      emit.mockClear();

      // A single residual advance (prompt redraw) — still not confirmed.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
      await monitor.tick();
      expect(emit).not.toHaveBeenCalled();

      // Activity stops advancing — the streak breaks; never became manual.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
      await monitor.tick();
      expect(emit).not.toHaveBeenCalled();
      expect(monitor.snapshot()).toEqual([]);
    });
  });

  describe('pane-state classifier (Tier 2)', () => {
    it('confirms a claude window running via a braille-spinner title on the very first tick, with no debounce', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
      listSessions.mockResolvedValue(makeSessions(
        'azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 5,
        [makePane({ command: 'claude', title: '⠐ タスク要約' })],
      ));

      await monitor.tick();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual', status: 'working' }),
      ]);
    });

    it('treats a claude window with a ✳-prefixed idle title as idle even with fresh activity', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
      listSessions.mockResolvedValue(makeSessions(
        'azito', 'agent-1', 3, Math.floor(Date.now() / 1000),
        [makePane({ command: 'claude', title: '✳ タスク要約' })],
      ));

      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);
    });

    it('flags a claude window as blocked via its screen tail once activity has advanced, keeping it a running entry', async () => {
      const captureScreen = vi.fn().mockResolvedValue({
        stdout: 'Allow this action?\n  enter to select · esc to cancel',
        stderr: '',
        code: 0,
      });
      monitor = new AgentActivityMonitor(
        { getRunning } as unknown as ExecuteTaskUseCase,
        windowRepoOf(findAll),
        mockRegistry(listSessions, captureScreen),
        { findByName } as unknown as IServerRepository,
        { emit } as unknown as NotificationBus,
      );

      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
      const base = Math.floor(Date.now() / 1000) - 5;
      // Title alone is inconclusive ('claude' matches no title rule) — the
      // screen tail is only consulted once activity has advanced since the
      // previous tick.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'claude', title: 'claude' })]));
      await monitor.tick(); // baseline — no prior activity to compare against, capture-pane not yet consulted
      expect(captureScreen).not.toHaveBeenCalled();
      expect(monitor.snapshot()).toEqual([]);

      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1, [makePane({ command: 'claude', title: 'claude' })]));
      await monitor.tick();
      expect(captureScreen).toHaveBeenCalledWith(expect.anything(), 'resolved-pane', -30);
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual', status: 'blocked' }),
      ]);
    });

    it('does not consult capture-pane for a generic worker (no classifier rules), and still confirms via the Tier 3 heuristic', async () => {
      const captureScreen = vi.fn();
      monitor = new AgentActivityMonitor(
        { getRunning } as unknown as ExecuteTaskUseCase,
        windowRepoOf(findAll),
        mockRegistry(listSessions, captureScreen),
        { findByName } as unknown as IServerRepository,
        { emit } as unknown as NotificationBus,
      );

      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      const base = Math.floor(Date.now() / 1000) - 5;
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'some-generic-tool' })]));
      await monitor.tick();
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1, [makePane({ command: 'some-generic-tool' })]));
      await monitor.tick();
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2, [makePane({ command: 'some-generic-tool' })]));
      await monitor.tick();

      expect(captureScreen).not.toHaveBeenCalled();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      ]);
    });
  });

  describe('onAgentExitedToShell (the agent died without a Stop hook)', () => {
    let onExited: ReturnType<typeof vi.fn<(windowId: number, observedAt: number) => void>>;

    beforeEach(() => {
      onExited = vi.fn<(windowId: number, observedAt: number) => void>();
      monitor = new AgentActivityMonitor(
        { getRunning } as unknown as ExecuteTaskUseCase,
        windowRepoOf(findAll),
        mockRegistry(listSessions, captureScreen),
        { findByName } as unknown as IServerRepository,
        { emit } as unknown as NotificationBus,
        undefined, undefined, undefined, undefined, undefined,
        onExited,
      );
      findAll.mockReturnValue([makeWindow({ id: 31, taskId: 7, tmuxTarget: 'azito:agent-1' })]);
    });

    it('reports the window once its pane is a bare shell', async () => {
      const base = Math.floor(Date.now() / 1000) - 5;
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'claude' })]));
      await monitor.tick();
      expect(onExited).not.toHaveBeenCalled();

      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'bash' })]));
      await monitor.tick();
      expect(onExited).toHaveBeenCalledWith(31, expect.any(Number));
    });

    it('stamps the report with the time before the panes were listed, so a question opened while the tick ran is not closed by it', async () => {
      const base = Math.floor(Date.now() / 1000) - 5;
      let listedAt = 0;
      listSessions.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        listedAt = Date.now();
        return makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'bash' })]);
      });
      const before = Date.now();
      await monitor.tick();
      const observedAt = onExited.mock.calls[0][1];
      expect(observedAt).toBeGreaterThanOrEqual(before);
      expect(observedAt).toBeLessThan(listedAt);
    });

    it('does not report a window whose server could not be listed', async () => {
      listSessions.mockRejectedValue(new Error('server down'));
      await monitor.tick();
      expect(onExited).not.toHaveBeenCalled();
    });

    it('does not report a pane whose foreground command is unknown (it is not known to be a shell)', async () => {
      const base = Math.floor(Date.now() / 1000) - 5;
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'cmd.exe', commandKnown: false })]));
      await monitor.tick();
      expect(onExited).not.toHaveBeenCalled();
    });
  });

  describe('recordHookSignal (Tier 1 event-driven detection)', () => {
    function baseSignal(overrides: Partial<Parameters<AgentActivityMonitor['recordHookSignal']>[0]> = {}) {
      return {
        serverName: 'local',
        sessionName: 'azito',
        windowIndex: 3,
        windowName: 'agent-1',
        paneIndex: 1,
        event: 'start' as const,
        ...overrides,
      };
    }

    // recordHookSignal() fires its own internal tick() synchronously (the
    // `ticking` guard flag is set before the first await), so a `tick()`
    // called immediately afterward from a test would just hit that guard and
    // return without waiting for the real work. Flush the microtask/macrotask
    // queue instead so the internal tick has actually settled.
    async function flush(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    it('records a hook from a tmux pane other than the first through muxPaneRef (the right pane of a split)', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      const getCached = vi.fn().mockReturnValue({ windowId: 1, ref: { kind: 'tmux', session: 'azito', window: 'agent-1' }, ordinal: 2, tmuxTarget: 'azito:agent-1' });
      monitor = new AgentActivityMonitor(
        { getRunning } as unknown as ExecuteTaskUseCase,
        windowRepoOf(findAll),
        mockRegistry(listSessions, captureScreen),
        { findByName } as unknown as IServerRepository,
        { emit } as unknown as NotificationBus,
        undefined,
        undefined,
        { getCached, warm: vi.fn() } as unknown as PaneHandleResolver,
      );
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));

      monitor.recordHookSignal(baseSignal({ event: 'start', muxPaneRef: '%5' }));
      await flush();

      expect(getCached).toHaveBeenCalled();
      expect(monitor.diagnostics().find((d) => d.target === 'azito:agent-1')?.hook).toEqual(expect.objectContaining({ lastEvent: 'start', matchedBy: 'muxPaneRef' }));
    });

    it('flips a matching window to running immediately on a start signal, with zero activity advances and even with stale activity', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      // Stale by Tier 2's own threshold — must not matter once a hook signal exists.
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 120));

      monitor.recordHookSignal(baseSignal({ event: 'start' }));
      await flush();

      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      ]);
    });

    it('keeps a window idle on every tick after a stop signal, even while the foreground pane stays non-shell', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));

      monitor.recordHookSignal(baseSignal({ event: 'start' }));
      await flush();
      expect(monitor.snapshot()).toHaveLength(1);

      monitor.recordHookSignal(baseSignal({ event: 'stop' }));
      await flush();
      expect(monitor.snapshot()).toEqual([]);

      // Foreground pane is still non-shell (e.g. claude still drawing its
      // final frame) and activity is fresh — the heuristic would normally
      // light this up, but the idle hook state must suppress it.
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);
    });

    it('drops hook state once the foreground pane becomes a bare shell, allowing the heuristic to resume afterward', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'claude' })]));

      monitor.recordHookSignal(baseSignal({ event: 'start' }));
      await flush();
      expect(monitor.snapshot()).toHaveLength(1);

      // Claude crashed without firing Stop — the pane fell back to a shell.
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'bash' })]));
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);

      // Hook state is cleared; the heuristic can now confirm a fresh run from
      // scratch — it must re-earn START_CONFIRM_ADVANCES (2 advances) just
      // like any brand-new key, i.e. a baseline observation plus two advances.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1, [makePane({ command: 'claude' })]));
      await monitor.tick(); // baseline observation for the sliding window
      expect(monitor.snapshot()).toEqual([]);
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2, [makePane({ command: 'claude' })]));
      await monitor.tick(); // 1st advance
      expect(monitor.snapshot()).toEqual([]);
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 3, [makePane({ command: 'claude' })]));
      await monitor.tick(); // 2nd advance — confirmed here
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      ]);
    });

    it('does not mistake an unknown foreground (Windows misao pane: only the launch command cmd.exe is known) for a bare shell: the hook stays running, no offline', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;
      const unknownForeground = [makePane({ command: 'cmd.exe', commandKnown: false })];
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, unknownForeground));

      monitor.recordHookSignal(baseSignal({ event: 'start' }));
      await flush();
      await monitor.tick();

      expect(monitor.snapshot()).toEqual([expect.objectContaining({ target: 'azito:agent-1', running: true })]);
      expect(monitor.diagnostics().find((d) => d.target === 'azito:agent-1')).toEqual(expect.objectContaining({ decidedBy: 'tier1_hook', state: 'working' }));
    });

    it('still drops the hook when the foreground is known and is cmd.exe (a real bare shell)', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'claude' })]));
      monitor.recordHookSignal(baseSignal({ event: 'start' }));
      await flush();
      expect(monitor.snapshot()).toHaveLength(1);

      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'cmd.exe', commandKnown: true })]));
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);
    });

    it('Tier 3 does not light up a pane whose foreground is unknown and whose launch command is a shell, however fresh its output', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;
      const unknownForeground = [makePane({ command: 'cmd.exe', commandKnown: false })];
      for (let i = 0; i < 4; i++) {
        listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + i, unknownForeground));
        await monitor.tick();
      }
      expect(monitor.snapshot()).toEqual([]);
    });

    it('releases an idle hook state once the pane becomes a bare shell, so a hookless agent in the same pane is later detected by the heuristic', async () => {
      // The Stop hook leaves the key 'idle'; that suppression must not
      // outlive the hooked process. After claude exits (bare shell), a
      // different agent that fires no Claude Code hooks (e.g. codex)
      // starting in the same pane must be detectable via Tier 2 again.
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'claude' })]));

      monitor.recordHookSignal(baseSignal({ event: 'stop' }));
      await flush();
      expect(monitor.snapshot()).toEqual([]);

      // While claude remains in the foreground, the idle hook state keeps
      // suppressing the heuristic even as activity advances.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1, [makePane({ command: 'claude' })]));
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);

      // claude exits — bare shell; the idle hook state is dropped here.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1, [makePane({ command: 'bash' })]));
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);

      // A hookless agent (codex) starts in the same pane: baseline + two
      // activity advances confirm it via the heuristic.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2, [makePane({ command: 'codex' })]));
      await monitor.tick(); // baseline observation for the sliding window
      expect(monitor.snapshot()).toEqual([]);
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 3, [makePane({ command: 'codex' })]));
      await monitor.tick(); // 1st advance
      expect(monitor.snapshot()).toEqual([]);
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 4, [makePane({ command: 'codex' })]));
      await monitor.tick(); // 2nd advance — confirmed by the heuristic
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      ]);
    });

    it('drops hook state when the window disappears', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));
      monitor.recordHookSignal(baseSignal({ event: 'start' }));
      await flush();
      expect(monitor.snapshot()).toHaveLength(1);

      findAll.mockReturnValue([]);
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);
    });

    it('matches by window name, by window index (no pane suffix), requires a matching pane when the target pins one, ignores other servers, and no-ops when nothing matches', async () => {
      // azito:agent-1.2 → name match, pane-pinned (pane 2).
      // azito:3         → index-form match, no pane suffix (matches any pane).
      // other-server's azito:agent-1.1 must never be affected.
      findAll.mockReturnValue([
        makeWindow({ id: 1, serverName: 'local', tmuxTarget: 'azito:agent-1', label: 'name-and-pane' }),
        makeWindow({ id: 2, serverName: 'local', tmuxTarget: 'azito:3', label: 'index-form-no-pane' }),
        makeWindow({ id: 3, serverName: 'other-server', tmuxTarget: 'azito:agent-1', label: 'other-server' }),
      ]);

      // Pane mismatch on the pane-pinned target: no match for either local window.
      monitor.recordHookSignal(baseSignal({ windowIndex: 3, windowName: 'agent-1', paneIndex: 9 }));
      await flush();
      expect(monitor.snapshot()).toEqual([]);

      // Correct pane on the pane-pinned target — both local windows should
      // flip (the index-form target has no pane suffix, so it matches
      // regardless of paneIndex); the other-server window must not.
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));
      monitor.recordHookSignal(baseSignal({ windowIndex: 3, windowName: 'agent-1', paneIndex: 2 }));
      await flush();

      const targets = monitor.snapshot().map((e) => e.target).sort();
      expect(targets).toEqual(['azito:3', 'azito:agent-1']);
    });

    it('immediately ticks so a caller need not wait for the next poll interval', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));

      monitor.recordHookSignal(baseSignal({ event: 'start' }));
      await flush();

      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        payload: expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      }));
    });
  });

  describe('recordSupervisorSignal (Tier 0 event-driven detection)', () => {
    // recordSupervisorSignal() fires its own internal tick() synchronously
    // (same `ticking` guard timing as recordHookSignal) — flush the task
    // queue so that internal tick has actually settled before asserting.
    async function flush(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    it('confirms running immediately on an active signal, bypassing the Tier 2 debounce entirely', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      // No listSessions call needed/mocked — Tier 0 must not consult tmux at all.

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active');
      await flush();

      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'supervised' }),
      ]);
    });

    it('marks a supervised agent in a task-bearing windows row as operation:false when no run is registered', async () => {
      // A `windows` row keeps its task_id after the run finished. Launching an
      // agent by hand in that window must NOT look like an operation run, or
      // the in-app "エージェント終了" notification is suppressed (it defers to
      // task:status, which never fires because no task is running).
      getRunning.mockReturnValue({});
      findAll.mockReturnValue([makeWindow({ taskId: 166, tmuxTarget: 'kessen:win--7mvr' })]);

      monitor.recordSupervisorSignal('local', 'kessen:win--7mvr', 'active');
      await flush();

      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ source: 'supervised', operation: false, taskId: 166 }),
      ]);
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'agent:activity',
        payload: expect.objectContaining({ running: true, operation: false, taskId: 166 }),
      }));
    });

    it('keeps operation:true for a supervised key that IS a registered execution run', async () => {
      getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });
      findAll.mockReturnValue([]);

      monitor.recordSupervisorSignal('local', 'azito:task-10', 'active', 10);
      await flush();

      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ source: 'supervised', operation: true, taskId: 10 }),
      ]);
    });

    it('confirms idle on an idle signal even while a hook state claims the same key is running', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));

      monitor.recordHookSignal({
        serverName: 'local', sessionName: 'azito', windowIndex: 3, windowName: 'agent-1', paneIndex: 1, event: 'start',
      });
      await flush();
      expect(monitor.snapshot()).toHaveLength(1);

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle');
      await flush();

      expect(monitor.snapshot()).toEqual([]);
    });

    it('releases the key back to Tier 1/2 detection on an exited signal', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      const base = Math.floor(Date.now() / 1000) - 5;

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active');
      await flush();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'supervised' }),
      ]);

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'exited');
      await flush();
      // Tier 0 state is gone; falls through to the Tier 2 heuristic, which
      // has not yet observed any activity for this key — idle.
      expect(monitor.snapshot()).toEqual([]);

      // The heuristic now works normally again for this key.
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base));
      await monitor.tick();
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 1));
      await monitor.tick();
      listSessions.mockResolvedValueOnce(makeSessions('azito', 'agent-1', 3, base + 2));
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      ]);
    });

    it('keeps supervisor state alive for a key no longer among the candidates (a live supervisor connection is its own ground truth)', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);
      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1');
      await flush();
      expect(monitor.snapshot()).toHaveLength(1);

      // Window removed — the supervisor connection itself is still live, so
      // the key must keep showing as running (now via the pure-supervised
      // path, since it is no longer a windows-table candidate either).
      findAll.mockReturnValue([]);
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'supervised', taskId: 7, label: 'agent-1' }),
      ]);

      // Only an explicit 'exited' signal removes it.
      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'exited');
      await flush();
      expect(monitor.snapshot()).toEqual([]);
    });

    it('immediately ticks so a caller need not wait for the next poll interval', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active');
      await flush();

      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        payload: expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'supervised' }),
      }));
    });

    it('propagates a title-derived blocked status into the entry and emits again on a working→blocked flip', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'working');
      await flush();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'supervised', status: 'working' }),
      ]);
      emit.mockClear();

      // The agent hit a permission prompt: still running, but blocked.
      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'blocked');
      await flush();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, status: 'blocked' }),
      ]);
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        payload: expect.objectContaining({ target: 'azito:agent-1', running: true, status: 'blocked' }),
      }));
    });

    it('leaves status undefined for a signal without one (old supervisor / byte-heuristic fallback)', async () => {
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active');
      await flush();

      const entry = monitor.snapshot()[0];
      expect(entry).toEqual(expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'supervised' }));
      expect(entry.status).toBeUndefined();
    });

    describe('idle → blocked refinement (claude keeps its idle title while a selection prompt is open)', () => {
      const WORKING_TITLE = '◐ タスク要約';
      const IDLE_TITLE = '✳ タスク要約';
      const BLOCKED_SCREEN = '  1. Yes\n  2. No\n  Enter to select · Esc to cancel';
      const PROMPT_SCREEN = '❯ ';

      let screenClient: ReturnType<typeof vi.fn>;
      let paneTitle: string;
      let screen: string;
      /**
       * `window_activity` of the fake pane. Held fixed unless a test redraws the
       * screen (drawScreen), which is what a real pane does — the screen-check
       * cache keys off exactly this, so a fixture that changed the screen
       * without it would be modelling something tmux cannot produce.
       */
      let paneActivity: number;
      let captureResult: { stdout: string; stderr: string; code: number } | Error;

      /**
       * A claude candidate whose pane title and screen the test drives
       * independently — the whole point being that the two disagree while an
       * AskUserQuestion selection is open.
       */
      function arrangeCandidate(initialTitle: string, initialScreen: string): void {
        paneTitle = initialTitle;
        screen = initialScreen;
        paneActivity = Math.floor(Date.now() / 1000) - 5;
        captureResult = { stdout: '', stderr: '', code: 0 };
        screenClient = vi.fn(async () => {
          if (captureResult instanceof Error) throw captureResult;
          return captureResult.code === 0 ? { ...captureResult, stdout: screen } : captureResult;
        });
        monitor = new AgentActivityMonitor(
          { getRunning } as unknown as ExecuteTaskUseCase,
          windowRepoOf(findAll),
          mockRegistry(listSessions, screenClient),
          { findByName } as unknown as IServerRepository,
          { emit } as unknown as NotificationBus,
        );
        findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
        listSessions.mockImplementation(async () => makeSessions(
          'azito', 'agent-1', 3, paneActivity,
          [makePane({ command: 'claude', title: paneTitle })],
        ));
      }

      /** Redraw the pane: new screen content, and the activity bump that always comes with it. */
      function drawScreen(next: string): void {
        screen = next;
        paneActivity += 1;
      }

      /** The selection prompt opens: claude drops back to its idle title, the screen does not. */
      function openSelectionPrompt(): void {
        paneTitle = IDLE_TITLE;
        drawScreen(BLOCKED_SCREEN);
      }

      /** Make the next screen reads fail the way a dying/busy tmux does. */
      function breakScreenReads(mode: 'exit-code' | 'throw'): void {
        captureResult = mode === 'throw'
          ? new Error('tmux: no server running')
          : { stdout: '', stderr: 'no such pane', code: 1 };
      }

      function stopPayloads(): Array<Record<string, unknown>> {
        return emit.mock.calls
          .map(([event]) => event.payload)
          .filter((p) => p.running === false);
      }

      describe('Tier 0 reported the key idle', () => {
        it('keeps the key running as blocked and emits no completion', async () => {
          arrangeCandidate(WORKING_TITLE, PROMPT_SCREEN);
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'working');
          await flush();
          emit.mockClear();

          openSelectionPrompt();
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle', 7, 'agent-1');
          await flush();

          expect(monitor.snapshot()).toEqual([
            expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'supervised', status: 'blocked' }),
          ]);
          expect(emit).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({ target: 'azito:agent-1', running: true, status: 'blocked' }),
          }));
          expect(stopPayloads()).toEqual([]);
        });

        it('emits the completion exactly once when the selection prompt clears', async () => {
          arrangeCandidate(WORKING_TITLE, PROMPT_SCREEN);
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'working');
          await flush();
          openSelectionPrompt();
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle', 7, 'agent-1');
          await flush();
          expect(monitor.snapshot()).toHaveLength(1);
          emit.mockClear();

          // The user answered: the pane is back at its prompt box, so the
          // screen no longer says blocked and Tier 0's idle stands.
          drawScreen(PROMPT_SCREEN);
          await monitor.tick();

          expect(monitor.snapshot()).toEqual([]);
          expect(stopPayloads()).toEqual([
            expect.objectContaining({ target: 'azito:agent-1', reason: 'completed' }),
          ]);

          emit.mockClear();
          await monitor.tick();
          expect(emit).not.toHaveBeenCalled();
        });

        it('leaves the idle standing when the screen is not blocked (completion announced as before)', async () => {
          arrangeCandidate(WORKING_TITLE, PROMPT_SCREEN);
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'working');
          await flush();
          emit.mockClear();

          paneTitle = IDLE_TITLE;
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle', 7, 'agent-1');
          await flush();

          expect(monitor.snapshot()).toEqual([]);
          expect(emit).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({ target: 'azito:agent-1', running: false, reason: 'completed' }),
          }));
        });

        it('reports the refinement in the diagnostics row without taking the decision from Tier 0', async () => {
          arrangeCandidate(WORKING_TITLE, PROMPT_SCREEN);
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'working');
          await flush();
          openSelectionPrompt();
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle', 7, 'agent-1');
          await flush();

          expect(monitor.diagnostics()).toEqual([
            expect.objectContaining({
              target: 'azito:agent-1',
              decidedBy: 'tier0_supervisor',
              state: 'blocked',
              refinedBy: 'tier2_title',
            }),
          ]);
        });

        it('does not attribute a refinement while Tier 0 reports the key working', async () => {
          // The screen is only ever consulted here by the pre-existing
          // working-title check (claude keeps its spinner during a permission
          // prompt); the idle refinement must not claim a working key.
          arrangeCandidate(WORKING_TITLE, PROMPT_SCREEN);
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'working');
          await flush();

          expect(monitor.snapshot()).toEqual([
            expect.objectContaining({ target: 'azito:agent-1', running: true, status: 'working' }),
          ]);
          expect(monitor.diagnostics()).toEqual([
            expect.objectContaining({ state: 'working', decidedBy: 'tier0_supervisor', refinedBy: undefined }),
          ]);
        });
      });

      describe('Tier 2 decided the key (no supervisor signal)', () => {
        // A supervisor that has not sent a frame yet — after a hub restart, or
        // right after it reconnected — leaves the key to Tier 2. Its title-only
        // verdict must not report a selection prompt as idle either.

        it('classifies an idle-titled claude pane showing a selection prompt as blocked', async () => {
          arrangeCandidate(IDLE_TITLE, BLOCKED_SCREEN);

          await monitor.tick();

          expect(monitor.snapshot()).toEqual([
            expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual', status: 'blocked' }),
          ]);
          expect(monitor.diagnostics()).toEqual([
            expect.objectContaining({ decidedBy: 'tier2_title', state: 'blocked' }),
          ]);
        });

        it('announces the completion once the selection prompt clears', async () => {
          arrangeCandidate(IDLE_TITLE, BLOCKED_SCREEN);
          await monitor.tick();
          emit.mockClear();

          drawScreen(PROMPT_SCREEN);
          await monitor.tick();

          expect(monitor.snapshot()).toEqual([]);
          expect(emit).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({ running: false, reason: 'completed' }),
          }));
        });
      });

      describe('the screen could not be read', () => {
        // 'could not look' must never be read as 'looked, not blocked': that is
        // what would announce a completion for a pane still waiting on the user.

        it.each([
          ['capture-pane exits non-zero', 'exit-code' as const],
          ['capture-pane throws', 'throw' as const],
        ])('keeps a blocked key blocked while %s', async (_label, mode) => {
          arrangeCandidate(WORKING_TITLE, PROMPT_SCREEN);
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'working');
          await flush();
          openSelectionPrompt();
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle', 7, 'agent-1');
          await flush();
          expect(monitor.snapshot()).toEqual([expect.objectContaining({ status: 'blocked' })]);
          emit.mockClear();

          breakScreenReads(mode);
          await monitor.tick();

          expect(monitor.snapshot()).toEqual([
            expect.objectContaining({ target: 'azito:agent-1', running: true, status: 'blocked' }),
          ]);
          expect(stopPayloads()).toEqual([]);
        });

        it('keeps a blocked key blocked while the tmux snapshot for its server fails', async () => {
          arrangeCandidate(WORKING_TITLE, PROMPT_SCREEN);
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'working');
          await flush();
          openSelectionPrompt();
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle', 7, 'agent-1');
          await flush();
          emit.mockClear();

          listSessions.mockRejectedValue(new Error('tmux: connection lost'));
          await monitor.tick();

          expect(monitor.snapshot()).toEqual([
            expect.objectContaining({ target: 'azito:agent-1', running: true, status: 'blocked' }),
          ]);
          expect(stopPayloads()).toEqual([]);
        });

        it('defers the completion when the read fails on the very tick the pane goes idle', async () => {
          // The failure mode that matters most: the selection prompt opens and
          // the check that would have seen it fails, so there is no blocked
          // state to hold yet — only the previous working one.
          arrangeCandidate(WORKING_TITLE, PROMPT_SCREEN);
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', 7, 'agent-1', 'working');
          await flush();
          emit.mockClear();

          openSelectionPrompt();
          breakScreenReads('exit-code');
          monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle', 7, 'agent-1');
          await flush();

          expect(monitor.snapshot()).toEqual([
            expect.objectContaining({ target: 'azito:agent-1', running: true, status: 'working' }),
          ]);
          expect(stopPayloads()).toEqual([]);

          // Reads recover and the pane really is blocked — no completion was lost.
          captureResult = { stdout: '', stderr: '', code: 0 };
          await monitor.tick();
          expect(monitor.snapshot()).toEqual([expect.objectContaining({ status: 'blocked' })]);
          expect(stopPayloads()).toEqual([]);
        });

        it('stops holding once the failures outlast the hold window', async () => {
          arrangeCandidate(IDLE_TITLE, BLOCKED_SCREEN);
          await monitor.tick();
          expect(monitor.snapshot()).toEqual([expect.objectContaining({ status: 'blocked' })]);

          breakScreenReads('throw');
          await monitor.tick();
          expect(monitor.snapshot()).toEqual([expect.objectContaining({ status: 'blocked' })]);

          vi.useFakeTimers();
          try {
            // Past UNKNOWN_HOLD_MS (30s): an unreadable pane must not pin a
            // running row forever, so the tier's own verdict stands again.
            vi.setSystemTime(Date.now() + 31_000);
            await monitor.tick();
          } finally {
            vi.useRealTimers();
          }

          expect(monitor.snapshot()).toEqual([]);
        });
      });

      describe('screen-check cost', () => {
        it('does not re-read a pane that has produced no output since the last check', async () => {
          arrangeCandidate(IDLE_TITLE, PROMPT_SCREEN);

          await monitor.tick();
          expect(screenClient).toHaveBeenCalledTimes(1);

          // Nothing was drawn (window_activity unchanged), so re-reading the
          // pane cannot change the answer — this is the permanently-idle
          // registered window that must not cost a capture every tick.
          await monitor.tick();
          await monitor.tick();
          expect(screenClient).toHaveBeenCalledTimes(1);
          expect(monitor.snapshot()).toEqual([]);
        });

        it('reads again as soon as the pane redraws', async () => {
          arrangeCandidate(IDLE_TITLE, PROMPT_SCREEN);
          await monitor.tick();
          await monitor.tick();
          expect(screenClient).toHaveBeenCalledTimes(1);

          drawScreen(BLOCKED_SCREEN);
          await monitor.tick();

          expect(screenClient).toHaveBeenCalledTimes(2);
          expect(monitor.snapshot()).toEqual([expect.objectContaining({ status: 'blocked' })]);
        });

        it('keeps re-reading a blocked pane, which may clear without redrawing much', async () => {
          arrangeCandidate(IDLE_TITLE, BLOCKED_SCREEN);
          await monitor.tick();
          await monitor.tick();

          expect(screenClient).toHaveBeenCalledTimes(2);
        });
      });
    });

    describe('operation-covered keys', () => {
      it('overrides a running operation entry with source supervised on an active signal, keeping the operation taskId', async () => {
        getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });

        monitor.recordSupervisorSignal('local', 'azito:task-10', 'active');
        await flush();

        expect(monitor.snapshot()).toEqual([
          expect.objectContaining({ target: 'azito:task-10', running: true, source: 'supervised', taskId: 10 }),
        ]);
      });

      it('shows a supervised-idle operation key as idle even while its run is still registered, and keeps it idle across later ticks', async () => {
        getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });

        monitor.recordSupervisorSignal('local', 'azito:task-10', 'active');
        await flush();
        expect(monitor.snapshot()).toHaveLength(1);
        emit.mockClear();

        // e.g. waiting_input between turns: the child stopped producing
        // output, the supervisor reported idle, but the operation run is
        // still registered.
        monitor.recordSupervisorSignal('local', 'azito:task-10', 'idle');
        await flush();
        expect(monitor.snapshot()).toEqual([]);
        expect(emit).toHaveBeenCalledWith(expect.objectContaining({
          payload: expect.objectContaining({ target: 'azito:task-10', running: false, source: 'supervised' }),
        }));

        // The idle supervisor state must survive subsequent poll ticks (not
        // be pruned and silently revert to the coarse operation-running).
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([]);

        // Once the supervisor reports active again, it flips straight back.
        monitor.recordSupervisorSignal('local', 'azito:task-10', 'active');
        await flush();
        expect(monitor.snapshot()).toEqual([
          expect.objectContaining({ target: 'azito:task-10', running: true, source: 'supervised', taskId: 10 }),
        ]);
      });

      it('keeps plain operation entries untouched when no supervisor state exists for the key', async () => {
        getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });

        await monitor.tick();

        expect(monitor.snapshot()).toEqual([
          expect.objectContaining({ target: 'azito:task-10', running: true, source: 'operation', taskId: 10 }),
        ]);
      });

      it('falls back to the plain operation entry after an exited signal releases the key', async () => {
        getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });

        monitor.recordSupervisorSignal('local', 'azito:task-10', 'idle');
        await flush();
        expect(monitor.snapshot()).toEqual([]);

        monitor.recordSupervisorSignal('local', 'azito:task-10', 'exited');
        await flush();
        expect(monitor.snapshot()).toEqual([
          expect.objectContaining({ target: 'azito:task-10', running: true, source: 'operation', taskId: 10 }),
        ]);
      });

      it('does not route a supervised-idle operation key through the manual heuristic even when an agent window row shares the key', async () => {
        getRunning.mockReturnValue({ 5: [{ taskId: 7, target: 'azito:agent-1', serverName: 'local' }] });
        findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1' })]);

        monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle');
        await flush();
        expect(monitor.snapshot()).toEqual([]);

        // The manual path would need listSessions; an operation-covered key
        // must never reach it, supervised-idle or not.
        expect(listSessions).not.toHaveBeenCalled();
      });
    });

    describe('pure supervised keys (no windows row, no operation run)', () => {
      // e.g. a manually launched `azs claude` pane that a tui-supervisor
      // wraps directly — there is no windows-table row and no operation run
      // for it at all; the supervisor connection alone must still surface it.

      it('shows a pure manual supervised key as running with source supervised and its own taskId/label on an active signal', async () => {
        monitor.recordSupervisorSignal('local', 'azito:manual-1', 'active', 42, 'claude');
        await flush();

        expect(listSessions).not.toHaveBeenCalled();
        expect(monitor.snapshot()).toEqual([
          expect.objectContaining({
            serverName: 'local', target: 'azito:manual-1', running: true, source: 'supervised', taskId: 42, label: 'claude',
          }),
        ]);
      });

      it('does not surface a pure manual supervised key as an entry while idle', async () => {
        monitor.recordSupervisorSignal('local', 'azito:manual-1', 'idle', 42, 'claude');
        await flush();

        expect(monitor.snapshot()).toEqual([]);
      });

      it('removes a pure manual supervised key on an exited signal (child_exit) and does not resurrect it on later ticks', async () => {
        monitor.recordSupervisorSignal('local', 'azito:manual-1', 'active', 42, 'claude');
        await flush();
        expect(monitor.snapshot()).toHaveLength(1);

        monitor.recordSupervisorSignal('local', 'azito:manual-1', 'exited');
        await flush();
        expect(monitor.snapshot()).toEqual([]);

        await monitor.tick();
        expect(monitor.snapshot()).toEqual([]);
      });

      it('removes a pure manual supervised key on a disconnected-style exited signal', async () => {
        // recordSupervisorSignal(..., 'exited') is what both child_exit and
        // registry 'disconnected' events funnel into (buildServer.ts) — the
        // monitor itself has one removal path for both.
        monitor.recordSupervisorSignal('local', 'azito:manual-2', 'active', null, 'codex');
        await flush();
        expect(monitor.snapshot()).toHaveLength(1);

        monitor.recordSupervisorSignal('local', 'azito:manual-2', 'exited');
        await flush();
        expect(monitor.snapshot()).toEqual([]);
      });

      it('does not consult tmux and survives repeated ticks with no candidates at all', async () => {
        findAll.mockReturnValue([]);
        getRunning.mockReturnValue({});

        monitor.recordSupervisorSignal('local', 'azito:manual-1', 'active', 42, 'claude');
        await flush();

        await monitor.tick();
        await monitor.tick();

        expect(listSessions).not.toHaveBeenCalled();
        expect(monitor.snapshot()).toEqual([
          expect.objectContaining({ target: 'azito:manual-1', running: true, source: 'supervised' }),
        ]);
      });
    });
  });

  describe('pane ID target guard', () => {
    it('parseWindowTarget returns empty session/windowSpec for pane ID format (%N)', () => {
      expect(parseWindowTarget('%912')).toEqual({ sessionName: '', windowSpec: '' });
      expect(parseWindowTarget('%0')).toEqual({ sessionName: '', windowSpec: '' });
    });

    it('parseWindowTarget correctly parses session:window.pane format', () => {
      expect(parseWindowTarget('sess:task-42.1')).toEqual({ sessionName: 'sess', windowSpec: 'task-42.1' });
      expect(parseWindowTarget('azito:agent-1')).toEqual({ sessionName: 'azito', windowSpec: 'agent-1' });
    });

    it('findLiveWindow returns null for pane ID format target', () => {
      const sessions = makeSessions('azito', 'task-42', 1, Math.floor(Date.now() / 1000));
      expect(findLiveWindow(sessions, '%912')).toBeNull();
    });

    it('findLiveWindow returns matching window for session:window format target', () => {
      const sessions = makeSessions('azito', 'task-42', 1, Math.floor(Date.now() / 1000));
      const result = findLiveWindow(sessions, 'azito:task-42.1');
      expect(result).not.toBeNull();
      expect(result!.name).toBe('task-42');
    });

    it('findLiveWindow falls back to tmuxTarget when muxRef is not provided', () => {
      const sessions = makeSessions('azito', 'task-42', 1, Math.floor(Date.now() / 1000));
      const result = findLiveWindow(sessions, 'azito:task-42');
      expect(result).not.toBeNull();
      expect(result!.name).toBe('task-42');
    });

    it('findLiveWindow falls back to tmuxTarget when muxRef does not match any live window', () => {
      const sessions = makeSessions('azito', 'task-42', 1, Math.floor(Date.now() / 1000));
      const result = findLiveWindow(sessions, 'azito:task-42', { kind: 'tmux', workspace: 'nonexistent', window: 'main' });
      expect(result).not.toBeNull();
      expect(result!.name).toBe('task-42');
    });

    it('does not create a duplicate entry when operation target matches windows table tmuxTarget', async () => {
      const target = 'azito:task-10';
      getRunning.mockReturnValue({ 5: [{ taskId: 10, target, serverName: 'local' }] });
      findAll.mockReturnValue([makeWindow({ taskId: 10, tmuxTarget: target })]);

      await monitor.tick();

      const entries = monitor.snapshot();
      expect(entries).toHaveLength(1);
      expect(entries[0].source).toBe('operation');
      expect(entries[0].target).toBe('azito:task-10');
    });
  });

  describe('window-level dedup (same tmux window, multiple DB rows)', () => {
    const nowSec = Math.floor(Date.now() / 1000);

    async function flush(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    it('deduplicates project-owned and task-owned rows into one entry and prefers taskId', async () => {
      findAll.mockReturnValue([
        makeWindow({ id: 1, ownerType: 'project', taskId: null, tmuxTarget: 'azito:win--2sg1', serverName: 'local' }),
        makeWindow({ id: 2, ownerType: 'task', taskId: 42, tmuxTarget: 'azito:win--2sg1', serverName: 'local' }),
      ]);
      listSessions.mockResolvedValue(makeSessions('azito', 'win--2sg1', 5, nowSec));

      monitor.recordHookSignal({
        serverName: 'local', sessionName: 'azito', windowIndex: 5,
        windowName: 'win--2sg1', paneIndex: 1, event: 'start',
      });
      await flush();

      const entries = monitor.snapshot();
      expect(entries).toHaveLength(1);
      expect(entries[0].taskId).toBe(42);
    });

    it('does not merge unrelated windows on the same server', async () => {
      findAll.mockReturnValue([
        makeWindow({ id: 1, tmuxTarget: 'azito:win--2sg1', serverName: 'local' }),
        makeWindow({ id: 2, tmuxTarget: 'azito:win--abc', serverName: 'local' }),
      ]);
      listSessions.mockResolvedValue([{
        name: 'azito',
        windowCount: 2,
        attached: false,
        created: 0,
        windows: [
          { index: 1, name: 'win--2sg1', active: true, activity: nowSec, panes: [makePane({})] },
          { index: 2, name: 'win--abc', active: true, activity: nowSec, panes: [makePane({})] },
        ],
      }]);

      monitor.recordHookSignal({
        serverName: 'local', sessionName: 'azito', windowIndex: 1,
        windowName: 'win--2sg1', paneIndex: 0, event: 'start',
      });
      monitor.recordHookSignal({
        serverName: 'local', sessionName: 'azito', windowIndex: 2,
        windowName: 'win--abc', paneIndex: 0, event: 'start',
      });
      await flush();

      const entries = monitor.snapshot();
      expect(entries).toHaveLength(2);
    });

    it('excludes window-table rows when operation covers the same window (pane suffix differs)', async () => {
      getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:win--2sg1', serverName: 'local' }] });
      findAll.mockReturnValue([
        makeWindow({ id: 1, tmuxTarget: 'azito:win--2sg1', serverName: 'local' }),
      ]);
      listSessions.mockResolvedValue(makeSessions('azito', 'win--2sg1', 5, nowSec));

      await monitor.tick();

      const entries = monitor.snapshot();
      expect(entries).toHaveLength(1);
      expect(entries[0].source).toBe('operation');
    });

    it('hook and supervisor signals with different pane suffixes converge to the same entry', async () => {
      findAll.mockReturnValue([
        makeWindow({ id: 1, ownerType: 'project', taskId: null, tmuxTarget: 'azito:win--2sg1', serverName: 'local' }),
        makeWindow({ id: 2, ownerType: 'task', taskId: 42, tmuxTarget: 'azito:win--2sg1', serverName: 'local' }),
      ]);
      listSessions.mockResolvedValue(makeSessions('azito', 'win--2sg1', 5, nowSec));

      // Hook signal matches the project-owned row (no pane suffix)
      monitor.recordHookSignal({
        serverName: 'local', sessionName: 'azito', windowIndex: 5,
        windowName: 'win--2sg1', paneIndex: 0, event: 'start',
      });
      await flush();

      expect(monitor.snapshot()).toHaveLength(1);

      // Supervisor signal arrives with the pane-suffixed target
      monitor.recordSupervisorSignal('local', 'azito:win--2sg1', 'active', 42);
      await flush();

      // Still one entry (supervisor overrides hook for same window key)
      const entries = monitor.snapshot();
      expect(entries).toHaveLength(1);
      expect(entries[0].source).toBe('supervised');
      expect(entries[0].taskId).toBe(42);
      expect(entries[0].target).toBe('azito:win--2sg1');
    });

    it('running→finished transition uses the same normalized target so frontend dedup works', async () => {
      findAll.mockReturnValue([
        makeWindow({ id: 1, ownerType: 'task', taskId: 42, tmuxTarget: 'azito:win--2sg1', serverName: 'local' }),
      ]);
      listSessions.mockResolvedValue(makeSessions('azito', 'win--2sg1', 5, nowSec));

      monitor.recordHookSignal({
        serverName: 'local', sessionName: 'azito', windowIndex: 5,
        windowName: 'win--2sg1', paneIndex: 1, event: 'start',
      });
      await flush();

      const runningTarget = monitor.snapshot()[0]?.target;
      expect(runningTarget).toBe('azito:win--2sg1');

      // Stop signal → entry disappears, emitted target matches
      emit.mockClear();
      monitor.recordHookSignal({
        serverName: 'local', sessionName: 'azito', windowIndex: 5,
        windowName: 'win--2sg1', paneIndex: 1, event: 'stop',
      });
      await flush();

      expect(monitor.snapshot()).toEqual([]);
      const finishedPayload = emit.mock.calls.find(
        (c: unknown[]) => (c[0] as { payload: { running: boolean } }).payload.running === false,
      )?.[0] as { payload: { target: string } } | undefined;
      expect(finishedPayload?.payload.target).toBe(runningTarget);
    });
  });

  describe('Tier 4 (process/transcript probe)', () => {
    /** The probe refresh is fire-and-forget; let it settle before the next tick reads its cache. */
    async function settleProbe(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    /** Probe rows in tests only set what they exercise; the outcome fields default to "nothing observed". */
    type PartialProbeEntry = Omit<ProcessActivityProbeEntry, 'completedAt' | 'interruptedAt'>
      & Partial<Pick<ProcessActivityProbeEntry, 'completedAt' | 'interruptedAt'>>;

    function makeMonitorWithProbe(
      list: () => Promise<PartialProbeEntry[]>,
      captureScreen = vi.fn().mockResolvedValue({ stdout: '', stderr: '', code: 0 }),
    ): AgentActivityMonitor {
      const probe = {
        list: async (): Promise<ProcessActivityProbeEntry[]> =>
          (await list()).map((e) => ({ completedAt: null, interruptedAt: null, ...e })),
      };
      return new AgentActivityMonitor(
        { getRunning } as unknown as ExecuteTaskUseCase,
        windowRepoOf(findAll),
        mockRegistry(listSessions, captureScreen),
        { findByName } as unknown as IServerRepository,
        { emit } as unknown as NotificationBus,
        probe,
      );
    }

    it('promotes a window no higher tier can speak for to running when the probe reports working', async () => {
      const list = vi.fn().mockResolvedValue([{ serverName: 'local', target: 'azito:agent-1', status: 'working' as const }]);
      monitor = makeMonitorWithProbe(list);
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      // Activity stale enough that the Tier 3 heuristic would call this idle —
      // Tier 4 must decide before it is ever reached.
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600,
        [makePane({ command: 'claude', title: 'claude' })]));

      await monitor.tick(); // kicks the probe refresh (fire-and-forget)
      await settleProbe();

      await monitor.tick();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      ]);
    });

    it('does not let a probe "idle" darken a window the Tier 3 heuristic would confirm', async () => {
      // The probe answers 'idle' both for a genuinely quiet agent and for a
      // window whose session it could not resolve at all, so it must not be
      // able to suppress Tier 3 — Tier 4 is additive only.
      monitor = makeMonitorWithProbe(async () => [{ serverName: 'local', target: 'azito:agent-1', status: 'idle' as const }]);
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      const base = Math.floor(Date.now() / 1000);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'some-generic-tool' })]));

      await monitor.tick();
      await settleProbe();
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base + 1, [makePane({ command: 'some-generic-tool' })]));
      await monitor.tick();
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base + 2, [makePane({ command: 'some-generic-tool' })]));
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([
        expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
      ]);
    });

    it('never re-lights a key the supervisor (Tier 0) reported idle', async () => {
      monitor = makeMonitorWithProbe(async () => [{ serverName: 'local', target: 'azito:agent-1', status: 'working' as const }]);
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000),
        [makePane({ command: 'claude', title: 'claude' })]));

      await monitor.tick();
      await settleProbe();
      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle');
      await settleProbe();

      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);
    });

    it('never re-lights a key the hook (Tier 1) reported idle', async () => {
      monitor = makeMonitorWithProbe(async () => [{ serverName: 'local', target: 'azito:agent-1', status: 'working' as const }]);
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000),
        [makePane({ command: 'claude', title: 'claude' })]));

      await monitor.tick();
      await settleProbe();
      monitor.recordHookSignal({
        serverName: 'local', sessionName: 'azito', windowIndex: 3,
        windowName: 'agent-1', paneIndex: 1, event: 'stop',
      });
      await settleProbe();

      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);
    });

    it('never re-lights a key the pane classifier (Tier 2) resolved as idle', async () => {
      monitor = makeMonitorWithProbe(async () => [{ serverName: 'local', target: 'azito:agent-1', status: 'working' as const }]);
      // A codex window whose title the classifier reads as idle.
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'codex' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000),
        [makePane({ command: 'codex', title: 'codex' })]));

      await monitor.tick();
      await settleProbe();
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);
    });


    it('stops trusting the cached snapshot once the probe keeps failing, instead of pinning a stale working', async () => {
      vi.useFakeTimers();
      try {
        const list = vi.fn()
          .mockResolvedValueOnce([{ serverName: 'local', target: 'azito:agent-1', status: 'working' as const }])
          .mockRejectedValue(new Error('ps failed'));
        monitor = makeMonitorWithProbe(list);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
        // Stale tmux activity: without Tier 4 this key is idle.
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));

        await monitor.tick();
        await vi.advanceTimersByTimeAsync(0);
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([
          expect.objectContaining({ target: 'azito:agent-1', running: true }),
        ]);

        // Probe now fails on every refresh; the last good snapshot may serve for
        // a while, but must not keep the key lit past PROCESS_PROBE_MAX_AGE_MS.
        await vi.advanceTimersByTimeAsync(61_000);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([]);
        expect(list.mock.calls.length).toBeGreaterThan(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not let a cached "working" convert an ended operation run into a manual entry', async () => {
      monitor = makeMonitorWithProbe(async () => [{ serverName: 'local', target: 'azito:agent-1', status: 'working' as const }]);
      findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
      getRunning.mockReturnValue({ 5: [{ taskId: 7, target: 'azito:agent-1', serverName: 'local' }] });

      await monitor.tick();
      await settleProbe();
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([expect.objectContaining({ source: 'operation', operation: true })]);

      // Run ends: the probe cache still says 'working' for this key, but the
      // operation's running:false transition must still be emitted and the key
      // must not silently reappear as a manual/Tier 4 entry.
      emit.mockClear();
      getRunning.mockReturnValue({});
      await monitor.tick();
      expect(monitor.snapshot()).toEqual([]);
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'agent:activity',
        payload: expect.objectContaining({ target: 'azito:agent-1', running: false, operation: true }),
      }));
    });

    it('re-arms Tier 4 for an ex-operation key once a fresh probe observes it non-working', async () => {
      vi.useFakeTimers();
      try {
        const status: { value: 'working' | 'idle' } = { value: 'working' };
        monitor = makeMonitorWithProbe(async () => [{ serverName: 'local', target: 'azito:agent-1', status: status.value }]);
        findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
        getRunning.mockReturnValue({ 5: [{ taskId: 7, target: 'azito:agent-1', serverName: 'local' }] });
        await monitor.tick();
        await vi.advanceTimersByTimeAsync(0);

        getRunning.mockReturnValue({});
        await monitor.tick(); // disarmed — no manual entry despite the cached 'working'
        expect(monitor.snapshot()).toEqual([]);

        // A fresh probe observes it stopped → re-arm.
        status.value = 'idle';
        await vi.advanceTimersByTimeAsync(16_000);
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([]);

        // It starts working again as a hand-driven agent: Tier 4 may speak now.
        status.value = 'working';
        await vi.advanceTimersByTimeAsync(16_000);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([
          expect.objectContaining({ target: 'azito:agent-1', running: true, source: 'manual' }),
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not await the probe on the tick path and survives a failing probe', async () => {
      const list = vi.fn().mockRejectedValue(new Error('ps failed'));
      monitor = makeMonitorWithProbe(list);
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));

      await expect(monitor.tick()).resolves.toBeUndefined();
      await settleProbe();
      await expect(monitor.tick()).resolves.toBeUndefined();
      expect(monitor.snapshot()).toEqual([]);
    });

    describe('stop reason (P3: finished 意味論の reason 駆動化)', () => {
      /** The `running: false` payload of the most recent emit for `target`, if any. */
      function lastStopPayload(target: string): { running: boolean; reason?: string } | undefined {
        const calls = emit.mock.calls
          .map((c: unknown[]) => (c[0] as { payload: { target: string; running: boolean; reason?: string } }).payload)
          .filter((p) => p.target === target && p.running === false);
        return calls[calls.length - 1];
      }

      it("labels a Tier 2 working→idle stop as 'completed'", async () => {
        monitor = makeMonitorWithProbe(async () => []);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
        const now = Math.floor(Date.now() / 1000);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, now, [makePane({ command: 'claude', title: '⠐ working' })]));
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true })]);

        emit.mockClear();
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, now, [makePane({ command: 'claude', title: '✳ idle' })]));
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')?.reason).toBe('completed');
      });

      it("labels a hook Stop signal as 'completed'", async () => {
        monitor = makeMonitorWithProbe(async () => []);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000),
          [makePane({ command: 'claude', title: '⠐ working' })]));
        await monitor.tick();

        emit.mockClear();
        monitor.recordHookSignal({
          serverName: 'local', sessionName: 'azito', windowIndex: 3,
          windowName: 'agent-1', paneIndex: 1, event: 'stop',
        });
        await settleProbe(); // recordHookSignal ticks internally (fire-and-forget)
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')?.reason).toBe('completed');
      });

      it("labels a supervisor active→idle report as 'completed'", async () => {
        monitor = makeMonitorWithProbe(async () => []);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));
        monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active');
        await settleProbe(); // recordSupervisorSignal ticks internally
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true, source: 'supervised' })]);

        emit.mockClear();
        monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle');
        await settleProbe();
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')?.reason).toBe('completed');
      });

      it('carries the window id when a window is deleted', async () => {
        monitor = makeMonitorWithProbe(async () => []);
        findAll.mockReturnValue([makeWindow({ id: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000), [makePane({ command: 'claude', title: '✳ idle' })]));
        await monitor.tick();
        emit.mockClear();
        findAll.mockReturnValue([]);
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')).toEqual(expect.objectContaining({ reason: 'deleted', windowId: 7 }));
      });

      it.each([
        ['renamed', { tmuxTarget: 'azito:renamed' }], ['put to sleep', { sleeping: true }],
      ])('does not announce an idle window that was %s as deleted', async (_name, change) => {
        monitor = makeMonitorWithProbe(async () => []);
        const now = Math.floor(Date.now() / 1000);
        findAll.mockReturnValue([makeWindow({ id: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, now, [makePane({ command: 'claude', title: '✳ idle' })]));
        await monitor.tick();
        emit.mockClear();
        findAll.mockReturnValue([makeWindow({ id: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude', ...change })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'renamed', 3, now, [makePane({ command: 'claude', title: '✳ idle' })]));
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')).toBeUndefined();
      });

      it('keeps a working window running through a rename', async () => {
        monitor = makeMonitorWithProbe(async () => []);
        const now = Math.floor(Date.now() / 1000);
        findAll.mockReturnValue([makeWindow({ id: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, now, [makePane({ command: 'claude', title: '⠐ working' })]));
        await monitor.tick();
        emit.mockClear();
        findAll.mockReturnValue([makeWindow({ id: 7, tmuxTarget: 'azito:renamed', workerType: 'claude' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'renamed', 3, now, [makePane({ command: 'claude', title: '⠐ working' })]));
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([expect.objectContaining({ target: 'azito:renamed', running: true, windowId: 7 })]);
        expect(lastStopPayload('azito:agent-1')).toBeUndefined();
      });

      it('keeps one row for a supervised window renamed while it runs, and follows it to its completion', async () => {
        monitor = makeMonitorWithProbe(async () => []);
        const now = Math.floor(Date.now() / 1000);
        findAll.mockReturnValue([makeWindow({ id: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, now, [makePane({ command: 'claude', title: '⠐ working' })]));
        monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', null, 'claude', 'working');
        await settleProbe(); await monitor.tick();
        emit.mockClear();
        findAll.mockReturnValue([makeWindow({ id: 7, tmuxTarget: 'azito:renamed', workerType: 'claude' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'renamed', 3, now, [makePane({ command: 'claude', title: '✳ idle' })]));
        monitor.recordRename('local', 'azito:agent-1', 'azito:renamed');
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([expect.objectContaining({ target: 'azito:renamed', running: true, windowId: 7 })]);
        expect(emit).not.toHaveBeenCalled();
        // The supervisor still reports the name it was started with.
        monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active', null, 'claude', 'blocked');
        await settleProbe(); await monitor.tick();
        expect(monitor.snapshot()).toEqual([expect.objectContaining({ target: 'azito:renamed', status: 'blocked' })]);
        monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle', null, 'claude');
        await settleProbe(); await monitor.tick();
        expect(monitor.snapshot()).toEqual([]);
        expect(lastStopPayload('azito:renamed')).toEqual(expect.objectContaining({ reason: 'completed', windowId: 7 }));
      });

      it('announces the deletion of a window that was asleep for a while', async () => {
        monitor = makeMonitorWithProbe(async () => []);
        const row = { id: 7, tmuxTarget: 'azito:agent-1', workerType: 'claude' as const };
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000), [makePane({ command: 'claude', title: '✳ idle' })]));
        findAll.mockReturnValue([makeWindow(row)]);
        await monitor.tick();
        findAll.mockReturnValue([makeWindow({ ...row, sleeping: true })]);
        await monitor.tick(); await monitor.tick();
        emit.mockClear();
        findAll.mockReturnValue([]);
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')).toEqual(expect.objectContaining({ reason: 'deleted', windowId: 7 }));
      });

      it("labels a vanished window as 'deleted' and does not repeat the announcement", async () => {
        monitor = makeMonitorWithProbe(async () => []);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000),
          [makePane({ command: 'claude', title: '⠐ working' })]));
        await monitor.tick();

        emit.mockClear();
        findAll.mockReturnValue([]); // window row deleted
        listSessions.mockResolvedValue([]);
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')?.reason).toBe('deleted');

        emit.mockClear();
        await monitor.tick();
        expect(emit).not.toHaveBeenCalled();
      });

      it("announces 'deleted' once for a window that was already idle, so a finished row can be dropped", async () => {
        monitor = makeMonitorWithProbe(async () => []);
        // Idle from the start (bare shell foreground, stale activity): never running.
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'claude' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([]);

        emit.mockClear();
        findAll.mockReturnValue([]);
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')).toEqual(expect.objectContaining({ reason: 'deleted' }));

        emit.mockClear();
        await monitor.tick();
        expect(emit).not.toHaveBeenCalled();
      });

      it("labels a probe-observed interrupt as 'interrupted', never as a completion", async () => {
        vi.useFakeTimers();
        try {
          const probe: { status: 'working' | 'idle'; interruptedAt: number | null } = { status: 'working', interruptedAt: null };
          monitor = makeMonitorWithProbe(async () => [{
            serverName: 'local', target: 'azito:agent-1', status: probe.status, interruptedAt: probe.interruptedAt,
          }]);
          findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
          listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
          await monitor.tick();
          await vi.advanceTimersByTimeAsync(0);
          await monitor.tick();
          expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true })]);

          // The user hits Esc: the transcript's last meaningful entry becomes an
          // interrupt marker. The key stops, but this is not a completion.
          probe.status = 'idle';
          probe.interruptedAt = Date.now();
          await vi.advanceTimersByTimeAsync(16_000);
          emit.mockClear();
          listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
          await monitor.tick();
          expect(monitor.snapshot()).toEqual([]);
          expect(lastStopPayload('azito:agent-1')?.reason).toBe('interrupted');
        } finally {
          vi.useRealTimers();
        }
      });

      it("synthesizes a 'completed' transition for a turn too short to be seen working", async () => {
        const completedAt = Date.now() - 1_000;
        monitor = makeMonitorWithProbe(async () => [{
          serverName: 'local', target: 'azito:agent-1', status: 'idle', completedAt, taskId: 42, label: 'agent-1',
        }]);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));

        await monitor.tick();
        await settleProbe();
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([]);
        expect(emit).toHaveBeenCalledWith(expect.objectContaining({
          type: 'agent:activity',
          payload: expect.objectContaining({
            target: 'azito:agent-1', running: false, reason: 'completed', taskId: 42,
          }),
        }));

        // The same completion must not be announced again on later ticks.
        emit.mockClear();
        await monitor.tick();
        expect(emit).not.toHaveBeenCalled();
      });

      it('does not synthesize a completion the probe reports as long past', async () => {
        monitor = makeMonitorWithProbe(async () => [{
          serverName: 'local', target: 'azito:agent-1', status: 'idle', completedAt: Date.now() - 10 * 60 * 1000,
        }]);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));

        await monitor.tick();
        await settleProbe();
        emit.mockClear();
        await monitor.tick();
        expect(emit).not.toHaveBeenCalled();
      });

      it("announces 'deleted' once when the tmux window disappears under a surviving windows row", async () => {
        // 行は残ったままウィンドウだけ消えるケース（review Important 1）。稼働していなくても
        // 完了行を落とせるよう一度は通知が要るが、毎ティック繰り返してはならない。
        monitor = makeMonitorWithProbe(async () => []);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
        await monitor.tick(); // window is live but idle — never running
        expect(monitor.snapshot()).toEqual([]);

        emit.mockClear();
        listSessions.mockResolvedValue([]); // tmux window gone, windows row still there
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')?.reason).toBe('deleted');

        emit.mockClear();
        await monitor.tick();
        expect(emit).not.toHaveBeenCalled();
      });

      it('does not let a cached completion resurrect a window that was just deleted', async () => {
        // review Important 2: 削除直後に「新鮮な cached completedAt」で completed を合成すると、
        // 削除で消したはずの完了行がクライアントで作り直される。
        monitor = makeMonitorWithProbe(async () => [{
          serverName: 'local', target: 'azito:agent-1', status: 'idle', completedAt: Date.now(),
        }]);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
        await monitor.tick();
        await settleProbe();
        await monitor.tick(); // the completion itself is announced here

        emit.mockClear();
        findAll.mockReturnValue([]); // window row deleted
        listSessions.mockResolvedValue([]);
        await monitor.tick();
        const stops = emit.mock.calls
          .map((c: unknown[]) => (c[0] as { payload: { target: string; running: boolean; reason?: string } }).payload)
          .filter((pl) => pl.target === 'azito:agent-1' && pl.running === false);
        expect(stops.map((pl) => pl.reason)).toEqual(['deleted']);

        emit.mockClear();
        await monitor.tick();
        expect(emit).not.toHaveBeenCalled();
      });

      it('attributes a completion synthesized for a just-ended run to the operation, not to a manual agent', async () => {
        // review Important 4: manual 扱いで合成するとフロントが task_done に加えて
        // agent_finished 通知を二重に出す（判定は payload.operation で行われるため）。
        monitor = makeMonitorWithProbe(async () => [{
          serverName: 'local', target: 'azito:agent-1', status: 'idle', completedAt: Date.now(), taskId: 7,
        }]);
        findAll.mockReturnValue([makeWindow({ taskId: 7, tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));
        getRunning.mockReturnValue({ 5: [{ taskId: 7, target: 'azito:agent-1', serverName: 'local' }] });
        await monitor.tick();
        await settleProbe();

        // The run ends between ticks; the probe's cached snapshot is what carries
        // its completion, so the stop is announced by the synthesis path.
        getRunning.mockReturnValue({});
        emit.mockClear();
        await monitor.tick();
        await monitor.tick();
        const stops = emit.mock.calls
          .map((c: unknown[]) => (c[0] as { payload: { target: string; running: boolean; reason?: string; operation: boolean; source: string; taskId?: number } }).payload)
          .filter((pl) => pl.target === 'azito:agent-1' && pl.running === false && pl.reason === 'completed');
        expect(stops).toHaveLength(1);
        expect(stops[0]).toEqual(expect.objectContaining({ operation: true, source: 'operation', taskId: 7 }));
      });

      it("labels a stop the Tier 3 heuristic merely aged out as 'unknown', never a completion", async () => {
        monitor = makeMonitorWithProbe(async () => []);
        findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
        const base = Math.floor(Date.now() / 1000);
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base, [makePane({ command: 'some-generic-tool' })]));
        await monitor.tick();
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base + 1, [makePane({ command: 'some-generic-tool' })]));
        await monitor.tick();
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base + 2, [makePane({ command: 'some-generic-tool' })]));
        await monitor.tick();
        expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true })]);

        emit.mockClear();
        listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, base - 600, [makePane({ command: 'some-generic-tool' })]));
        await monitor.tick();
        expect(lastStopPayload('azito:agent-1')?.reason).toBe('unknown');
      });
    });

    it('refreshes the probe at most once per PROCESS_PROBE_REFRESH_MS, not on every tick', async () => {
      const list = vi.fn().mockResolvedValue([]);
      monitor = makeMonitorWithProbe(list);
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));

      await monitor.tick();
      await settleProbe();
      await monitor.tick();
      await monitor.tick();
      expect(list).toHaveBeenCalledTimes(1);
    });
  });
  describe('diagnostics() (read-only Tier attribution)', () => {
    it('attributes a supervised window to Tier 0 and reports its last transition', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active');
      // recordSupervisorSignal fires its own tick; flush it before asserting.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(monitor.diagnostics()).toEqual([
        expect.objectContaining({
          serverName: 'local',
          target: 'azito:agent-1',
          decidedBy: 'tier0_supervisor',
          state: 'working',
          // Tier 0 の判定は「どの接続のシグナルに基づくか」を持つ（再接続後の古い判定を
          // 集約側が undecided に落とせるようにするため）。
          evidenceAt: expect.any(Number),
          lastTransition: expect.objectContaining({ running: true }),
        }),
      ]);
    });

    it('attributes a hook Stop to Tier 1 with the hook signal that produced it', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));

      monitor.recordHookSignal({
        serverName: 'local', sessionName: 'azito', windowIndex: 3, windowName: 'agent-1', paneIndex: 1, event: 'stop',
      });
      // recordHookSignal fires its own tick; flush it before asserting.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(monitor.diagnostics()).toEqual([
        expect.objectContaining({
          decidedBy: 'tier1_hook',
          state: 'idle',
          hook: expect.objectContaining({ lastEvent: 'stop' }),
        }),
      ]);
    });

    it('attributes a probe-only window to Tier 4 and carries the probe material', async () => {
      const probe = {
        list: async () => [{
          serverName: 'local', target: 'azito:agent-1', status: 'working' as const,
          completedAt: null, interruptedAt: null, tailState: 'in_progress', lastEntryTimestampMs: 1234,
        }],
      };
      monitor = new AgentActivityMonitor(
        { getRunning } as unknown as ExecuteTaskUseCase,
        windowRepoOf(findAll),
        mockRegistry(listSessions, captureScreen),
        { findByName } as unknown as IServerRepository,
        { emit } as unknown as NotificationBus,
        probe,
      );
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      // Stale activity: Tier 3 would call this idle, so a 'working' verdict can only be Tier 4's.
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000) - 600));

      await monitor.tick();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await monitor.tick();

      expect(monitor.diagnostics()).toEqual([
        expect.objectContaining({
          decidedBy: 'tier4_probe',
          state: 'working',
          probe: expect.objectContaining({ status: 'working', tailState: 'in_progress', lastEntryTimestampMs: 1234 }),
        }),
      ]);
    });
  });

  it('excludes sleeping windows from manual-candidate enumeration', async () => {
    findAll.mockReturnValue([
      makeWindow({ id: 1, tmuxTarget: 'azito:agent-1', sleeping: true }),
      makeWindow({ id: 2, tmuxTarget: 'azito:agent-2', sleeping: false }),
    ]);
    const base = Math.floor(Date.now() / 1000) - 5;
    listSessions.mockResolvedValue(makeSessions('azito', 'agent-2', 2, base));

    await monitor.tick();

    // The sleeping window must never appear in diagnostics (it's filtered out
    // before the manual-candidate loop even considers it).
    const diag = monitor.diagnostics();
    expect(diag.every((d: { target: string }) => !d.target.includes('agent-1'))).toBe(true);
    // The non-sleeping window still appears (as idle — it needs debounce ticks
    // to confirm running, but it must at least be enumerated).
    const agent2 = diag.find((d: { target: string }) => d.target.includes('agent-2'));
    expect(agent2).toBeDefined();
  });

  // ─── Tier 0 mux ───

  describe('Tier 0 mux', () => {
    // recordMuxSignal calls void tick() internally, so we need to let that
    // complete before checking results. Helper to drain the microtask queue.
    const drain = () => new Promise<void>(r => setTimeout(r, 10));

    it('mux working makes a candidate running with decidedBy tier0_mux', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 0, nowSec()));

      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();

      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'agent:activity',
        payload: expect.objectContaining({ running: true, target: 'azito:agent-1' }),
      }));
      const diag = monitor.diagnostics();
      const entry = diag.find((d: { target: string }) => d.target === 'azito:agent-1');
      expect(entry?.decidedBy).toBe('tier0_mux');
      expect(entry?.state).toBe('working');
    });

    it('mux blocked makes a candidate running with blocked status', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 0, nowSec()));

      monitor.recordMuxSignal('local', 'azito:agent-1', 'blocked');
      await drain();

      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'agent:activity',
        payload: expect.objectContaining({ running: true, status: 'blocked' }),
      }));
      const diag = monitor.diagnostics();
      const entry = diag.find((d: { target: string }) => d.target === 'azito:agent-1');
      expect(entry?.decidedBy).toBe('tier0_mux');
      expect(entry?.state).toBe('blocked');
    });

    it('mux idle stops a previously-running candidate', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 0, nowSec()));

      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();
      emit.mockClear();

      monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
      await drain();

      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'agent:activity',
        payload: expect.objectContaining({ running: false, target: 'azito:agent-1' }),
      }));
    });

    it('mux done stops a candidate with completed reason', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 0, nowSec()));

      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();
      emit.mockClear();

      monitor.recordMuxSignal('local', 'azito:agent-1', 'done');
      await drain();

      expect(emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'agent:activity',
        payload: expect.objectContaining({ running: false, target: 'azito:agent-1', reason: 'completed' }),
      }));
    });

    it('drops the mux state of a window whose row was deleted, so no phantom tier0_mux row remains', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 0, nowSec()));
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();
      expect(monitor.diagnostics()).toEqual([expect.objectContaining({ target: 'azito:agent-1', decidedBy: 'tier0_mux' })]);

      findAll.mockReturnValue([]);
      await monitor.tick();
      await monitor.tick();

      expect(monitor.diagnostics().filter((d: { target: string }) => d.target === 'azito:agent-1')).toEqual([]);
      expect(monitor.snapshot()).toEqual([]);
    });

    it('mux unknown falls through to lower tiers', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 0, nowSec()));

      monitor.recordMuxSignal('local', 'azito:agent-1', 'unknown');
      await drain();

      const diag = monitor.diagnostics();
      const entry = diag.find((d: { target: string }) => d.target === 'azito:agent-1');
      expect(entry?.decidedBy).not.toBe('tier0_mux');
    });

    it('supervisor takes priority over mux for the same key', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 0, nowSec()));

      monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active');
      await drain();

      const diag = monitor.diagnostics();
      const entry = diag.find((d: { target: string }) => d.target === 'azito:agent-1');
      expect(entry?.decidedBy).toBe('tier0_supervisor');
    });

    it('mux takes priority over tier 2 and tier 3', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 0, nowSec()));

      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();

      const diag = monitor.diagnostics();
      const entry = diag.find((d: { target: string }) => d.target === 'azito:agent-1');
      expect(entry?.decidedBy).toBe('tier0_mux');
    });

    it('mux applies to operation runs when supervisor is absent', async () => {
      getRunning.mockReturnValue({ 5: [{ taskId: 10, target: 'azito:task-10', serverName: 'local' }] });

      monitor.recordMuxSignal('local', 'azito:task-10', 'blocked');
      await drain();

      const diag = monitor.diagnostics();
      const entry = diag.find((d: { target: string }) => d.target === 'azito:task-10');
      expect(entry?.decidedBy).toBe('tier0_mux');
      expect(entry?.state).toBe('blocked');
    });

    it('done clears mux state so lower tiers take over on next tick', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 0, nowSec()));

      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();
      emit.mockClear();

      monitor.recordMuxSignal('local', 'azito:agent-1', 'done');
      await drain();
      emit.mockClear();

      await monitor.tick();
      const diag = monitor.diagnostics();
      const entry = diag.find((d: { target: string }) => d.target === 'azito:agent-1');
      expect(entry?.decidedBy).not.toBe('tier0_mux');
    });
  });

  describe('Tier 0 mux on a misao server (blocked refinement from the screen)', () => {
    const BLOCKED_SCREEN = '  1. Yes\n  2. No\n  Enter to select · Esc to cancel';
    const PROMPT_SCREEN = '❯ ';
    const MISAO_REF = { kind: 'misao' as const, workspace: 'azito', window: 'w_01J8ZK3M5N7P9Q2R4S6T8V0WXY' };
    const drain = () => new Promise<void>((r) => setTimeout(r, 10));

    let screen: string;
    let paneActivity: number;
    let screenReads: ReturnType<typeof vi.fn>;
    let resolvePane: ReturnType<typeof vi.fn>;

    function arrange(window: Partial<Window> = { muxRef: MISAO_REF }): void {
      screen = PROMPT_SCREEN;
      paneActivity = nowSec() - 5;
      screenReads = vi.fn(async () => ({ stdout: screen, stderr: '', code: 0 }));
      resolvePane = vi.fn().mockResolvedValue('p_01J8ZK3M5N7P9Q2R4S6T8V0WXA');
      findByName.mockReturnValue({ name: 'local', type: 'local', defaultMux: 'misao' as const, muxRuntime: 'system' } as ServerConfig);
      monitor = new AgentActivityMonitor(
        { getRunning } as unknown as ExecuteTaskUseCase,
        windowRepoOf(findAll),
        mockRegistry(listSessions, screenReads, resolvePane),
        { findByName } as unknown as IServerRepository,
        { emit } as unknown as NotificationBus,
      );
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'claude', ...window })]);
      listSessions.mockImplementation(async () => {
        const sessions = makeSessions('azito', 'agent-1', 0, paneActivity, [makePane({ command: 'claude', title: '✳ idle' })]);
        sessions[0].windows[0].ref = MISAO_REF;
        return sessions;
      });
    }

    /** A redraw changes the screen and always bumps the pane's activity, which the screen-check cache keys off. */
    function drawScreen(next: string): void {
      screen = next;
      paneActivity += 1;
    }

    function diagnosticsRow() {
      return monitor.diagnostics().find((d) => d.target === 'azito:agent-1');
    }

    function stopPayloads(): Array<Record<string, unknown>> {
      return emit.mock.calls.map(([event]) => event.payload).filter((p) => p.running === false);
    }

    it('a working mux state with a blocked screen is blocked, still decided by tier0_mux and marked refinedBy tier2_title', async () => {
      arrange();
      screen = BLOCKED_SCREEN;
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working', { decidedBy: 'title' });
      await drain();

      expect(monitor.snapshot()).toEqual([expect.objectContaining({ target: 'azito:agent-1', running: true, status: 'blocked' })]);
      expect(diagnosticsRow()).toEqual(expect.objectContaining({ state: 'blocked', decidedBy: 'tier0_mux', refinedBy: 'tier2_title' }));
    });

    it('an exited signal that arrives while a tick is awaiting the screen still completes on the next tick', async () => {
      arrange();
      // A title the screen prefetch does not pick up, so the read happens inside this key's own evaluation.
      listSessions.mockImplementation(async () => {
        const sessions = makeSessions('azito', 'agent-1', 0, paneActivity, [makePane({ command: 'claude', title: 'claude' })]);
        sessions[0].windows[0].ref = MISAO_REF;
        return sessions;
      });
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();
      emit.mockClear();

      let releaseScreen!: () => void;
      screenReads.mockImplementationOnce(() => new Promise((r) => {
        releaseScreen = () => r({ stdout: screen, stderr: '', code: 0 });
      }));
      drawScreen(PROMPT_SCREEN);
      const inFlight = monitor.tick();
      await vi.waitFor(() => expect(releaseScreen).toBeDefined());
      monitor.recordMuxSignal('local', 'azito:agent-1', 'done', { decidedBy: 'exit' });
      releaseScreen();
      await inFlight;

      // The signal re-runs a tick right after the in-flight one, and that tick publishes the completion.
      await drain();
      expect(stopPayloads()).toEqual([expect.objectContaining({ target: 'azito:agent-1', reason: 'completed' })]);
    });

    it('reads the first pane of the window found through its mux_ref', async () => {
      arrange();
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();

      expect(resolvePane).toHaveBeenCalledWith(expect.objectContaining({ defaultMux: 'misao' as const, muxRuntime: 'system' }), MISAO_REF, 1);
    });

    it('a working mux state with an ordinary screen stays working without refinedBy', async () => {
      arrange();
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();

      expect(monitor.snapshot()[0].status).toBeUndefined();
      expect(diagnosticsRow()).toEqual(expect.objectContaining({ state: 'working', decidedBy: 'tier0_mux' }));
      expect(diagnosticsRow()?.refinedBy).toBeUndefined();
    });

    it('an idle mux state with a blocked screen stays running as blocked and emits no completion', async () => {
      arrange();
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();
      drawScreen(BLOCKED_SCREEN);
      monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
      await drain();

      expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true, status: 'blocked' })]);
      expect(diagnosticsRow()).toEqual(expect.objectContaining({ state: 'blocked', decidedBy: 'tier0_mux', refinedBy: 'tier2_title' }));
      expect(stopPayloads()).toEqual([]);
    });

    it('an idle mux state with an ordinary screen stops the key', async () => {
      arrange();
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();
      monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
      await drain();

      expect(monitor.snapshot()).toEqual([]);
      expect(stopPayloads()).toEqual([expect.objectContaining({ target: 'azito:agent-1' })]);
    });

    describe('Stop hook completion', () => {
      const hook = (event: 'start' | 'stop') => monitor.recordResolvedHookSignal('local', 'azito:agent-1', event);
      const completions = () => stopPayloads().filter((p) => p.reason === 'completed');

      afterEach(() => {
        vi.useRealTimers();
      });

      it('a Stop hook followed by idle completes at once, exactly one completed announcement', async () => {
        arrange();
        hook('start');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();
        hook('stop');
        await drain();
        emit.mockClear();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        await drain();

        expect(stopPayloads()).toEqual([expect.objectContaining({ target: 'azito:agent-1', reason: 'completed' })]);
        expect(diagnosticsRow()).toEqual(expect.objectContaining({ state: 'idle', decidedBy: 'tier0_mux', refinedBy: 'tier1_hook_stop' }));
      });

      it('idle first, Stop within the grace: the key is held running, then completed exactly once', async () => {
        arrange();
        hook('start');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();
        emit.mockClear();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        await drain();

        expect(stopPayloads()).toEqual([]);
        expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true })]);

        hook('stop');
        await drain();

        expect(stopPayloads()).toEqual([expect.objectContaining({ target: 'azito:agent-1', reason: 'completed' })]);
        expect(monitor.snapshot()).toEqual([]);
      });

      it('a Stop that arrives while a tick is in flight is not dropped', async () => {
        arrange();
        hook('start');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        await drain();
        emit.mockClear();

        let releaseScreen!: () => void;
        listSessions.mockImplementationOnce(() => new Promise((r) => {
          releaseScreen = () => r(makeSessions('azito', 'agent-1', 0, paneActivity, [makePane({ command: 'claude', title: '✳ idle' })]).map((ses) => {
            ses.windows[0].ref = MISAO_REF;
            return ses;
          }));
        }));
        const inFlight = monitor.tick();
        await vi.waitFor(() => expect(releaseScreen).toBeDefined());
        hook('stop');
        releaseScreen();
        await inFlight;
        await drain();

        expect(completions()).toHaveLength(1);
      });

      it('idle first and no Stop within the grace is announced as a plain idle, and a later Stop does not upgrade it', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        arrange();
        hook('start');
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        await drain();
        expect(stopPayloads()).toEqual([]);

        vi.advanceTimersByTime(10_000);
        await monitor.tick();
        expect(stopPayloads()).toEqual([expect.not.objectContaining({ reason: 'completed' })]);
        emit.mockClear();

        vi.advanceTimersByTime(10);
        hook('stop');
        await drain();
        expect(completions()).toEqual([]);
      });

      /** Holds the next listSessions call until released, so a tick is in flight while the test sends signals. */
      function holdNextTick(): { start: () => Promise<void>; release: () => void } {
        let release: (() => void) | undefined;
        listSessions.mockImplementationOnce(() => new Promise((r) => {
          release = () => r(makeSessions('azito', 'agent-1', 0, paneActivity, [makePane({ command: 'claude', title: '✳ idle' })]).map((ses) => {
            ses.windows[0].ref = MISAO_REF;
            return ses;
          }));
        }));
        return {
          start: async () => {
            void monitor.tick();
            await vi.waitFor(() => expect(release).toBeDefined());
          },
          release: () => release!(),
        };
      }

      it('an idle that arrives while a tick is in flight is evaluated right after it, so blocked shows at once', async () => {
        arrange();
        hook('start');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();

        const held = holdNextTick();
        await held.start();
        drawScreen(BLOCKED_SCREEN);
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        held.release();
        await drain();

        expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true, status: 'blocked' })]);
        expect(diagnosticsRow()).toEqual(expect.objectContaining({ state: 'blocked', refinedBy: 'tier2_title' }));
      });

      it('an idle that arrives during a tick is held and marked, and a Stop after the grace does not complete it', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        arrange();
        hook('start');
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();

        const held = holdNextTick();
        await held.start();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        held.release();
        await drain();
        expect(diagnosticsRow()?.heldForStopHook).toBe(true);

        vi.advanceTimersByTime(5_000);
        await monitor.tick();
        emit.mockClear();
        vi.advanceTimersByTime(10);
        hook('stop');
        await drain();

        expect(completions()).toEqual([]);
      });

      it('idle without any hook is announced at once as a plain idle', async () => {
        arrange();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        await drain();

        expect(stopPayloads()).toEqual([expect.not.objectContaining({ reason: 'completed' })]);
        expect(diagnosticsRow()?.refinedBy).toBeUndefined();
      });

      it('a working report after the Stop hook keeps the following idle from completing', async () => {
        arrange();
        hook('stop');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        await drain();

        expect(completions()).toEqual([]);
        expect(diagnosticsRow()?.refinedBy).toBeUndefined();
      });

      it('a blocked screen wins over the Stop hook', async () => {
        arrange();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();
        hook('stop');
        await drain();
        emit.mockClear();
        drawScreen(BLOCKED_SCREEN);
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        await drain();

        expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true, status: 'blocked' })]);
        expect(diagnosticsRow()).toEqual(expect.objectContaining({ state: 'blocked', refinedBy: 'tier2_title' }));
        expect(stopPayloads()).toEqual([]);
      });

      it('a blocked screen during the hold shows blocked at once, with no held marker', async () => {
        arrange();
        hook('start');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();
        drawScreen(BLOCKED_SCREEN);
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        await drain();

        expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true, status: 'blocked' })]);
        expect(diagnosticsRow()).toEqual(expect.objectContaining({ state: 'blocked', refinedBy: 'tier2_title' }));
        expect(diagnosticsRow()?.heldForStopHook).toBeUndefined();
      });

      it('marks a held idle in diagnostics, and clears the mark once the Stop arrives', async () => {
        arrange();
        hook('start');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
        await drain();
        monitor.recordMuxSignal('local', 'azito:agent-1', 'idle');
        await drain();
        expect(diagnosticsRow()).toEqual(expect.objectContaining({ state: 'working', decidedBy: 'tier0_mux', heldForStopHook: true }));

        hook('stop');
        await drain();
        expect(diagnosticsRow()?.heldForStopHook).toBeUndefined();
      });
    });

    it('an exited (done) pane is a completion even when its last screen looks blocked, with no refinedBy', async () => {
      arrange();
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();
      drawScreen(BLOCKED_SCREEN);
      monitor.recordMuxSignal('local', 'azito:agent-1', 'done', { decidedBy: 'exit' });
      await drain();

      expect(stopPayloads()).toEqual([expect.objectContaining({ target: 'azito:agent-1', reason: 'completed' })]);
      expect(monitor.snapshot()).toEqual([]);
      expect(diagnosticsRow()?.refinedBy).toBeUndefined();
    });

    it('holds the blocked status when the screen cannot be read', async () => {
      arrange();
      screen = BLOCKED_SCREEN;
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();
      screenReads.mockResolvedValue({ stdout: '', stderr: 'gone', code: 1 });
      await monitor.tick();

      expect(monitor.snapshot()).toEqual([expect.objectContaining({ running: true, status: 'blocked' })]);
    });

    it('reads a row without a mux_ref as a tmux window, not through the misao path, on a misao-default server', async () => {
      arrange({ muxRef: undefined });
      screen = BLOCKED_SCREEN;
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working');
      await drain();

      // The window's own kind decides (#311): rows that predate mux_ref are tmux, whatever the server's default mux.
      for (const [, ref] of resolvePane.mock.calls) expect(ref).toMatchObject({ kind: 'tmux' });
      expect(monitor.snapshot()[0]).toEqual(expect.objectContaining({ running: true }));
    });

    it.each([
      ['bash', true, 'bytes', false],
      ['claude', true, 'bytes', true],
      ['bash', false, 'bytes', true],
      ['bash', true, 'title', true],
      ['bash', true, 'profile', true],
    ])('applies the shell exception only to known shell bytes (%s, %s, %s)', async (command, commandKnown, decidedBy, tier0) => {
      arrange();
      listSessions.mockImplementation(async () => {
        const sessions = makeSessions('azito', 'agent-1', 0, paneActivity, [makePane({ command, commandKnown })]);
        sessions[0].windows[0].ref = MISAO_REF;
        return sessions;
      });
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working', { decidedBy });
      await drain();
      expect(diagnosticsRow()?.decidedBy === 'tier0_mux').toBe(tier0);
    });

    it('releases bytes working when the first pane returns to a shell', async () => {
      arrange();
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working', { decidedBy: 'bytes' });
      await drain();
      expect(diagnosticsRow()?.decidedBy).toBe('tier0_mux');
      listSessions.mockImplementation(async () => {
        const sessions = makeSessions('azito', 'agent-1', 0, nowSec(), [makePane({ command: 'bash' })]);
        sessions[0].windows[0].ref = MISAO_REF;
        return sessions;
      });
      await monitor.tick();
      expect(diagnosticsRow()?.decidedBy).not.toBe('tier0_mux');
      expect(stopPayloads()).toEqual([expect.objectContaining({ reason: 'offline' })]);
    });

    it('uses the first pane even when another pane is running an agent', async () => {
      arrange();
      listSessions.mockImplementation(async () => {
        const sessions = makeSessions('azito', 'agent-1', 0, nowSec(), [makePane({ command: 'bash' }), makePane({ index: 2, command: 'claude' })]);
        sessions[0].windows[0].ref = MISAO_REF;
        return sessions;
      });
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working', { decidedBy: 'bytes' });
      await drain();
      expect(diagnosticsRow()?.decidedBy).not.toBe('tier0_mux');
    });

    it('keeps bytes working when the workspace listing is unavailable', async () => {
      arrange();
      listSessions.mockRejectedValue(new Error('unavailable'));
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working', { decidedBy: 'bytes' });
      await drain();
      expect(diagnosticsRow()?.decidedBy).toBe('tier0_mux');
    });

    it('falls through an empty codex title to the heuristic and its unknown stop reason', async () => {
      arrange({ muxRef: MISAO_REF, workerType: 'codex' });
      listSessions.mockImplementation(async () => {
        const sessions = makeSessions('azito', 'agent-1', 0, nowSec() - 100, [makePane({ command: 'codex', title: '' })]);
        sessions[0].windows[0].ref = MISAO_REF;
        return sessions;
      });
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working', { decidedBy: 'title' });
      await drain();
      monitor.recordMuxSignal('local', 'azito:agent-1', 'unknown');
      await drain();
      expect(diagnosticsRow()).toEqual(expect.objectContaining({ decidedBy: 'tier3_heuristic', state: 'idle' }));
      expect(stopPayloads()).toEqual([expect.objectContaining({ reason: 'unknown' })]);
    });

    it('exposes the mux material (status, rule name, time) in diagnostics', async () => {
      arrange();
      monitor.recordMuxSignal('local', 'azito:agent-1', 'working', { decidedBy: 'bytes' });
      await drain();

      expect(diagnosticsRow()?.mux).toEqual({ status: 'working', decidedBy: 'bytes', at: expect.any(Number) });
    });

    it('recordResolvedHookSignal records a Tier 1 hook state for the resolved window', async () => {
      arrange();
      monitor.recordResolvedHookSignal('local', 'azito:agent-1', 'start');
      await drain();

      expect(diagnosticsRow()?.hook).toEqual(expect.objectContaining({ lastEvent: 'start', matchedBy: 'muxPaneRef' }));
    });
  });

  describe('isKeyWorking()', () => {
    it('returns true when the key is decided as working', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'active');
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(monitor.isKeyWorking('local', 'azito:agent-1')).toBe(true);
    });

    it('returns false when the key is decided as idle', async () => {
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1', workerType: 'generic' })]);
      listSessions.mockResolvedValue(makeSessions('azito', 'agent-1', 3, Math.floor(Date.now() / 1000)));

      monitor.recordSupervisorSignal('local', 'azito:agent-1', 'idle');
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(monitor.isKeyWorking('local', 'azito:agent-1')).toBe(false);
    });

    it('returns false for an unknown key', () => {
      expect(monitor.isKeyWorking('unknown', 'nonexistent')).toBe(false);
    });
  });
});

describe('AgentActivityMonitor session id updates (hook sessionId)', () => {
  const OLD_ID = '11111111-1111-4111-8111-111111111111';
  const NEW_ID = '22222222-2222-4222-8222-222222222222';
  let findAll: ReturnType<typeof vi.fn>;
  let updateAgentSessionIdByWindow: ReturnType<typeof vi.fn>;
  let onSessionIdUpdated: ReturnType<typeof vi.fn<(serverName: string, target: string, windowId: number, from: string | null, to: string, event: string) => void>>;
  let monitor: AgentActivityMonitor;

  function signal(overrides: Partial<Parameters<AgentActivityMonitor['recordHookSignal']>[0]> = {}) {
    return {
      serverName: 'local',
      sessionName: 'azito',
      windowIndex: 3,
      windowName: 'agent-1',
      paneIndex: 1,
      event: 'session' as const,
      sessionId: NEW_ID,
      ...overrides,
    };
  }

  beforeEach(() => {
    findAll = vi.fn().mockReturnValue([makeWindow({ id: 9, tmuxTarget: 'azito:agent-1', agentSessionId: OLD_ID })]);
    updateAgentSessionIdByWindow = vi.fn();
    onSessionIdUpdated = vi.fn<(serverName: string, target: string, windowId: number, from: string | null, to: string, event: string) => void>();
    monitor = new AgentActivityMonitor(
      { getRunning: vi.fn().mockReturnValue({}) } as unknown as ExecuteTaskUseCase,
      { findAll, updateAgentSessionIdByWindow } as unknown as IWindowRepository,
      mockRegistry(vi.fn().mockResolvedValue([]), vi.fn().mockResolvedValue({ stdout: '', stderr: '', code: 0 })),
      { findByName: vi.fn().mockReturnValue({ name: 'local', type: 'local' }) } as unknown as IServerRepository,
      { emit: vi.fn() } as unknown as NotificationBus,
      undefined,
      undefined,
      undefined,
      onSessionIdUpdated,
    );
  });

  it('updates the agent session id of the matched window on a session event', () => {
    monitor.recordHookSignal(signal());

    expect(updateAgentSessionIdByWindow).toHaveBeenCalledWith('local', 'azito:agent-1', NEW_ID);
  });

  it('does not touch the hook activity state on a session event', () => {
    monitor.recordHookSignal(signal());

    expect((monitor as unknown as { hookStates: Map<string, unknown> }).hookStates.size).toBe(0);
  });

  it('does not replace a recorded SessionStart with a delayed activity session id', () => {
    findAll.mockReturnValue([makeWindow({ id: 9, tmuxTarget: 'azito:agent-1', agentSessionId: OLD_ID, claudeConfigDir: '/config' })]);
    monitor.recordHookSignal(signal({ event: 'stop' }));
    expect(updateAgentSessionIdByWindow).not.toHaveBeenCalled();
  });

  it('also updates the session id on a start event that carries one', () => {
    monitor.recordHookSignal(signal({ event: 'start' }));

    expect(updateAgentSessionIdByWindow).toHaveBeenCalledWith('local', 'azito:agent-1', NEW_ID);
  });

  it('does not update a non-agent window', () => {
    findAll.mockReturnValue([makeWindow({ windowType: 'terminal', workerType: null, tmuxTarget: 'azito:agent-1', agentSessionId: OLD_ID })]);

    monitor.recordHookSignal(signal());

    expect(updateAgentSessionIdByWindow).not.toHaveBeenCalled();
  });

  it('does not update when the session id is unchanged', () => {
    monitor.recordHookSignal(signal({ sessionId: OLD_ID }));

    expect(updateAgentSessionIdByWindow).not.toHaveBeenCalled();
    expect(onSessionIdUpdated).not.toHaveBeenCalled();
  });

  it('does nothing when no window matches', () => {
    monitor.recordHookSignal(signal({ windowName: 'other' }));

    expect(updateAgentSessionIdByWindow).not.toHaveBeenCalled();
    expect(onSessionIdUpdated).not.toHaveBeenCalled();
  });

  it('calls onSessionIdUpdated and records the update in diagnostics', () => {
    monitor.recordHookSignal(signal());

    expect(onSessionIdUpdated).toHaveBeenCalledWith('local', 'azito:agent-1', 9, OLD_ID, NEW_ID, 'session');
  });

  it('updates through recordResolvedHookSignal (misao / muxPaneRef path) without changing hook state', () => {
    monitor.recordResolvedHookSignal('local', 'azito:agent-1', 'session', NEW_ID);

    expect(updateAgentSessionIdByWindow).toHaveBeenCalledWith('local', 'azito:agent-1', NEW_ID);
    expect(onSessionIdUpdated).toHaveBeenCalledWith('local', 'azito:agent-1', 9, OLD_ID, NEW_ID, 'session');
  });
});


describe('SessionStart pane delivery', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'linux', configurable: true }));
  afterEach(() => Object.defineProperty(process, 'platform', originalPlatform));

  it('keeps Windows session tracking without recording a configuration directory', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    const updateAgentSessionIdByWindow = vi.fn();
    const updateClaudeSessionByPane = vi.fn();
    const recordClaudeReport = vi.fn();
    const resolver = { getCached: vi.fn().mockReturnValue(null), warm: vi.fn(), invalidatePane: vi.fn(), resolveWindowByPaneHandle: vi.fn() };
    const monitor = new AgentActivityMonitor(
      { getRunning: vi.fn().mockReturnValue({}) } as unknown as ExecuteTaskUseCase,
      { findAll: () => [makeWindow({ id: 9, tmuxTarget: 'azito:agent-1', agentSessionId: 'old' })], updateAgentSessionIdByWindow, updateClaudeSessionByPane, recordClaudeReport } as unknown as IWindowRepository,
      mockRegistry(vi.fn(), vi.fn()),
      { findByName: () => ({ name: 'local', type: 'local' }) } as unknown as IServerRepository,
      { emit: vi.fn() } as unknown as NotificationBus,
      undefined, undefined, resolver as never,
    );
    monitor.recordHookSignal({ serverName: 'local', sessionName: 'azito', windowIndex: 3, windowName: 'agent-1', paneIndex: 1, event: 'session', muxPaneRef: '%1', sessionId: 'new', claudeConfigDir: '/config', claudeConfigDirExplicit: true, hookTimestamp: '100' });
    expect(updateAgentSessionIdByWindow).toHaveBeenCalledWith('local', 'azito:agent-1', 'new');
    expect(updateClaudeSessionByPane).not.toHaveBeenCalled();
    // Kept apart for moving the conversation into a chat, on every host.
    expect(recordClaudeReport).toHaveBeenCalledWith(9, expect.objectContaining({ configDir: expect.any(String) }));
    expect(resolver.resolveWindowByPaneHandle).not.toHaveBeenCalled();
  });

  it('falls back to window matching when pane resolution times out', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const updateAgentSessionIdByWindow = vi.fn();
      const resolver = { getCached: vi.fn().mockReturnValue(null), warm: vi.fn(), invalidatePane: vi.fn(), resolveWindowByPaneHandle: vi.fn().mockResolvedValue(null) };
      const monitor = new AgentActivityMonitor(
        { getRunning: vi.fn().mockReturnValue({}) } as unknown as ExecuteTaskUseCase,
        { findAll: () => [makeWindow({ id: 9, tmuxTarget: 'azito:agent-1', agentSessionId: 'old' })], updateAgentSessionIdByWindow } as unknown as IWindowRepository,
        mockRegistry(vi.fn(), vi.fn()),
        { findByName: () => ({ name: 'local', type: 'local' }) } as unknown as IServerRepository,
        { emit: vi.fn() } as unknown as NotificationBus,
        undefined, undefined, resolver as never,
      );
      monitor.recordHookSignal({ serverName: 'local', sessionName: 'azito', windowIndex: 3, windowName: 'agent-1', paneIndex: 1, event: 'session', muxPaneRef: '%1', sessionId: 'new', claudeConfigDir: '/config', claudeConfigDirExplicit: true, hookTimestamp: '100' });
      await vi.advanceTimersByTimeAsync(16_100);
      expect(updateAgentSessionIdByWindow).toHaveBeenCalledWith('local', 'azito:agent-1', 'new');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not resolve pane'));
    } finally { warn.mockRestore(); vi.useRealTimers(); }
  });

  it('retries before registration and ignores an older delivery after a newer one', async () => {
    vi.useFakeTimers();
    try {
      const updateClaudeSessionByPane = vi.fn();
      const resolved = { tmuxTarget: 'azito:agent-1', ordinal: 1 };
      const resolver = { invalidatePane: vi.fn(), resolveWindowByPaneHandle: vi.fn().mockResolvedValueOnce(null).mockResolvedValue(resolved) };
      const monitor = new AgentActivityMonitor(
        { getRunning: vi.fn().mockReturnValue({}) } as unknown as ExecuteTaskUseCase,
        { findAll: () => [makeWindow({ id: 9, tmuxTarget: 'azito:agent-1' })], updateClaudeSessionByPane, recordClaudeReport: vi.fn() } as unknown as IWindowRepository,
        mockRegistry(vi.fn(), vi.fn()),
        { findByName: () => ({ name: 'local', type: 'local' }) } as unknown as IServerRepository,
        { emit: vi.fn() } as unknown as NotificationBus,
        undefined, undefined, resolver as never,
      );
      monitor.recordClaudeSessionHook('local', '%1', 'older', '/old', '100', true);
      await vi.advanceTimersByTimeAsync(0);
      monitor.recordClaudeSessionHook('local', '%1', 'newer', '/new', '200', false);
      await vi.advanceTimersByTimeAsync(2100);
      monitor.recordClaudeSessionHook('local', '%1', 'older', '/old', '100', true);
      expect(updateClaudeSessionByPane).toHaveBeenCalledTimes(1);
      expect(updateClaudeSessionByPane).toHaveBeenCalledWith('local', 'azito:agent-1', 1, 'newer', '/new', false);
    } finally { vi.useRealTimers(); }
  });

  it('retries an event until its window becomes registered', async () => {
    vi.useFakeTimers();
    try {
      const updateClaudeSessionByPane = vi.fn();
      const resolver = { invalidatePane: vi.fn(), resolveWindowByPaneHandle: vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ tmuxTarget: 'azito:agent-1', ordinal: 2 }) };
      const monitor = new AgentActivityMonitor(
        { getRunning: vi.fn().mockReturnValue({}) } as unknown as ExecuteTaskUseCase,
        { findAll: () => [makeWindow({ id: 9, tmuxTarget: 'azito:agent-1' })], updateClaudeSessionByPane, recordClaudeReport: vi.fn() } as unknown as IWindowRepository,
        mockRegistry(vi.fn(), vi.fn()),
        { findByName: () => ({ name: 'local', type: 'local' }) } as unknown as IServerRepository,
        { emit: vi.fn() } as unknown as NotificationBus,
        undefined, undefined, resolver as never,
      );
      monitor.recordClaudeSessionHook('local', '%2', 'session', '/config', '100', true);
      await vi.advanceTimersByTimeAsync(2100);
      expect(updateClaudeSessionByPane).toHaveBeenCalledWith('local', 'azito:agent-1', 2, 'session', '/config', true);
    } finally { vi.useRealTimers(); }
  });
});
