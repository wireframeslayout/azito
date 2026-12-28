import { createHash } from 'node:crypto';
import { readQuestionPicker } from './pickerReader';
import type { PickerScreen } from '../notifications/pickerScreen';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { appendReferenceBlock, asPaneHandle, type MuxPaneInfo } from '@azito/shared';
import { WindowInputService } from './WindowInputService';
import type { IWindowRepository, Window } from '../windows/Window';
import type { IMuxClient } from '../tmux/IMuxClient';
import { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { MuxOperationUnsupportedError } from '../tmux/MuxCapabilityError';
import type { IServerRepository, ServerConfig } from '../servers/Server';

const transportStub = { getTransport: () => ({ listProcesses: async () => [] }) } as unknown as import('../servers/transport/TransportFactory').TransportFactory;

const CLAUDE_SCREEN = '──────────────\n❯\n──────────────\nbypass permissions on';
const CODEX_SCREEN = '› Ask Codex to do anything\n\n? for shortcuts';
const LOCAL_SERVER: ServerConfig = {
  name: 'local',
  type: 'local',
  host: null,
  agentPort: null,
  agentToken: null,
  agentVersion: null,
  sshHost: null,
  defaultMux: 'tmux' as const, muxRuntime: 'system',
  hostProfile: null, sshHostFingerprint: null,
  isolationIntent: false,
  isolationVerifiedAt: null,
  isolationReport: null, isolationCleanupReport: null, maxChats: 8,
  createdAt: '2026-01-01T00:00:00Z',
};

function buildWindow(overrides: Partial<Window> = {}): Window {
  return {
    id: 42,
    ownerType: 'task',
    projectId: 1,
    taskId: null,
    serverName: 'local',
    tmuxTarget: 'main:0',
    label: null,
    labelSource: 'auto',
    isPrimary: true,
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

function buildPane(overrides: Partial<MuxPaneInfo> = {}): MuxPaneInfo {
  return {
    paneId: '%1',
    sessionName: 'main',
    windowIndex: 0,
    windowName: 'agent',
    paneIndex: 0,
    currentPath: '/tmp',
    currentCommand: 'claude',
    ...overrides,
  };
}

function buildDeps(opts: {
  findById?: IWindowRepository['findById'];
  listAllPanes?: IMuxClient['listAllPanes'];
  sendTextToHandle?: IMuxClient['sendTextToHandle'];
  sendKeysToHandle?: IMuxClient['sendKeysToHandle'];
  isPaneInModeByHandle?: IMuxClient['isPaneInModeByHandle'];
  /** The pane's foreground command; `null` = the host cannot tell (a Windows misao pane). */
  foreground?: string | null;
  screen?: string;
  copyMode?: boolean;
  servers?: ServerConfig[];
} = {}) {
  const windowRepo = {
    findById: opts.findById ?? (() => buildWindow()),
  } as unknown as IWindowRepository;

  const calls: { sendTextToHandle: unknown[]; sendKeysToHandle: unknown[]; wait: number[]; cancelPaneModeByHandle: unknown[] } =
    { sendTextToHandle: [], sendKeysToHandle: [], wait: [], cancelPaneModeByHandle: [] };

  const driver = {
    paneCommandByHandle: async () => (opts.foreground === undefined ? 'node' : opts.foreground),
    panePidByHandle: async () => null,
    captureScreen: async () => ({ code: 0, stderr: '', stdout: opts.screen ?? CLAUDE_SCREEN }),
    caps: { copyMode: opts.copyMode ?? true },
    listAllPanes: opts.listAllPanes ?? (async () => [buildPane()]),
    sendTextToHandle: opts.sendTextToHandle ?? (async (...args: unknown[]) => { calls.sendTextToHandle.push(args); }),
    sendKeysToHandle: opts.sendKeysToHandle ?? (async (...args: unknown[]) => { calls.sendKeysToHandle.push(args); }),
    isPaneInModeByHandle: opts.isPaneInModeByHandle ?? (async () => false),
    cancelPaneModeByHandle: async (...args: unknown[]) => { calls.cancelPaneModeByHandle.push(args); },
  } as unknown as IMuxClient;

  const muxDriverRegistry = { resolve: () => driver, resolveKind: () => driver } as unknown as MuxDriverRegistry;

  const serverRepo = {
    findByName: (name: string) => (opts.servers ?? [LOCAL_SERVER]).find((s) => s.name === name) ?? null,
  } as unknown as IServerRepository;

  const wait = async (ms: number) => { calls.wait.push(ms); };

  return { windowRepo, muxDriverRegistry, serverRepo, calls, wait };
}

describe('WindowInputService', () => {
  describe('sendInput', () => {
    const draftScreen = '──────────────\n❯ draft\n──────────────\nbypass permissions on';

    it('types the message and Enter over the input the person saw', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls, wait } = buildDeps({ screen: draftScreen });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub, wait);
      expect(await service.sendInput(42, asPaneHandle('%1'), 'hello', createHash('sha256').update('draft').digest('hex'))).toBe('ok');
      expect(calls.sendTextToHandle).toEqual([[LOCAL_SERVER, '%1', 'hello']]);
      expect(calls.sendKeysToHandle).toEqual([[LOCAL_SERVER, '%1', ['Enter']]]);
    });

    it.each([null, 'f'.repeat(64)])('types nothing over an input the person did not see (%s)', async (overInput) => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ screen: draftScreen });
      const result = await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).sendInput(42, asPaneHandle('%1'), 'hello', overInput);
      expect(result).toMatchObject({ code: 'input_not_empty', input: { text: 'draft' } });
      expect(calls.sendTextToHandle).toEqual([]);
      expect(calls.sendKeysToHandle).toEqual([]);
    });

    it('uses paste before Enter for multiline input', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps();
      const driver = muxDriverRegistry.resolve(LOCAL_SERVER);
      driver.pasteTextToHandle = vi.fn(async () => {});
      driver.sendKeysToHandle = vi.fn(async () => {});
      expect(await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).sendInput(42, asPaneHandle('%1'), 'one\ntwo', null)).toBe('ok');
      expect(driver.pasteTextToHandle).toHaveBeenCalledWith(LOCAL_SERVER, '%1', 'one\ntwo');
      expect(driver.sendKeysToHandle).toHaveBeenCalledWith(LOCAL_SERVER, '%1', ['Enter']);
    });

    it.each([
      ['claude', CLAUDE_SCREEN], ['codex', CODEX_SCREEN],
    ])('types a message with its block of references as one paste for %s, and one without as before', async (workerType, screen) => {
      const { windowRepo, muxDriverRegistry, serverRepo, wait } = buildDeps({ findById: () => buildWindow({ workerType }), screen });
      const driver = muxDriverRegistry.resolve(LOCAL_SERVER);
      driver.pasteTextToHandle = vi.fn(async () => {});
      driver.sendTextToHandle = vi.fn(async () => {});
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub, wait);
      const composed = appendReferenceBlock('tell @W-7', [{ number: 'W-7', kind: 'chat', name: 'x', project: 'p', server: 'local', state: 'idle' }]);
      expect(await service.sendInput(42, asPaneHandle('%1'), composed, null)).toBe('ok');
      expect(vi.mocked(driver.pasteTextToHandle).mock.calls).toEqual([[LOCAL_SERVER, '%1', composed]]);
      expect(driver.sendTextToHandle).not.toHaveBeenCalled();
      expect(await service.sendInput(42, asPaneHandle('%1'), 'plain', null)).toBe('ok');
      expect(vi.mocked(driver.sendTextToHandle).mock.calls).toEqual([[LOCAL_SERVER, '%1', 'plain']]);
    });

    it('pastes a tab instead of typing it as a key', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps();
      const driver = muxDriverRegistry.resolve(LOCAL_SERVER);
      driver.pasteTextToHandle = vi.fn(async () => {});
      expect(await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).sendInput(42, asPaneHandle('%1'), 'a\tb', null)).toBe('ok');
      expect(driver.pasteTextToHandle).toHaveBeenCalledWith(LOCAL_SERVER, '%1', 'a\tb');
    });

    it.each([[{ foreground: 'bash' }, 'worker_exited_to_shell'], [{ screen: 'Do you trust this folder?' }, 'trust_dialog']])('does not send into a shell or dialog', async (opts, code) => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps(opts);
      const result = await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).sendInput(42, asPaneHandle('%1'), 'hello', null);
      expect(result).toEqual(expect.objectContaining({ code }));
      expect(calls.sendTextToHandle).toEqual([]);
      expect(calls.sendKeysToHandle).toEqual([]);
    });

    it.each([
      ['claude', CLAUDE_SCREEN], ['codex', CODEX_SCREEN],
    ])('detects a %s process for a window without workerType', async (kind, screen) => {
      const { windowRepo, muxDriverRegistry, serverRepo, wait, calls } = buildDeps({ findById: () => buildWindow({ workerType: null }), screen });
      const driver = muxDriverRegistry.resolve(LOCAL_SERVER);
      driver.panePidByHandle = vi.fn().mockResolvedValue(100);
      const root = { pid: 100, ppid: 1, startMs: 1, executable: null, commandLine: 'node', rssBytes: null };
      const child = { ...root, pid: 101, ppid: 100, startMs: 2, commandLine: kind };
      const transport = { getTransport: () => ({ listProcesses: async () => [root, child] }) } as unknown as import('../servers/transport/TransportFactory').TransportFactory;
      expect(await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transport, wait).sendInput(42, asPaneHandle('%1'), 'hello', null)).toBe('ok');
      expect(calls.sendKeysToHandle).toEqual([[LOCAL_SERVER, '%1', ['Enter']]]);
      if (kind === 'codex') expect(calls.wait).toContain(200);
    });

    it('refuses an unidentified process without sending', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls, wait } = buildDeps({ findById: () => buildWindow({ workerType: null }) });
      const driver = muxDriverRegistry.resolve(LOCAL_SERVER);
      driver.panePidByHandle = vi.fn().mockResolvedValue(100);
      const transport = { getTransport: () => ({ listProcesses: async () => [] }) } as unknown as import('../servers/transport/TransportFactory').TransportFactory;
      expect(await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transport, wait).sendInput(42, asPaneHandle('%1'), 'hello', null)).toMatchObject({ code: 'unsupported_worker' });
      expect(calls.sendTextToHandle).toEqual([]);
      expect(calls.sendKeysToHandle).toEqual([]);
    });

    it('returns window_not_found when the window does not exist', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ findById: () => undefined });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendInput(42, asPaneHandle('%1'), 'hello', null);
      expect(result).toBe('window_not_found');
    });

    it('returns window_not_found when the window\'s server no longer exists', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ servers: [] });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendInput(42, asPaneHandle('%1'), 'hello', null);
      expect(result).toBe('window_not_found');
    });

    it('returns pane_not_found when the pane no longer exists', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ listAllPanes: async () => [] });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendInput(42, asPaneHandle('%1'), 'hello', null);
      expect(result).toBe('pane_not_found');
    });

    it('returns pane_not_found when the pane exists but belongs to a different window (cross-window attack)', async () => {
      // paneId '%1' is real, but lives in session "other", window 0 — not the target window "main:0".
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({
        listAllPanes: async () => [buildPane({ paneId: '%1', sessionName: 'other', windowIndex: 0 })],
      });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendInput(42, asPaneHandle('%1'), 'hello', null);
      expect(result).toBe('pane_not_found');
    });

    it('sends literal text followed by Enter and returns ok', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls, wait } = buildDeps();
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub, wait);
      const result = await service.sendInput(42, asPaneHandle('%1'), 'echo hello', null);
      expect(result).toBe('ok');
      expect(calls.sendTextToHandle).toEqual([[LOCAL_SERVER, '%1', 'echo hello']]);
      expect(calls.sendKeysToHandle).toEqual([[LOCAL_SERVER, '%1', ['Enter']]]);
    });

    it('does not wait before Enter for workerType "claude" (no submitDelayMs)', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls, wait } = buildDeps({ findById: () => buildWindow({ workerType: 'claude' }) });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub, wait);
      await service.sendInput(42, asPaneHandle('%1'), 'echo hello', null);
      expect(calls.wait).toEqual([]);
    });

    it('waits the codex submitDelayMs between literal text and Enter (Ink TUI drops Enter sent too early)', async () => {
      const order: string[] = [];
      const { windowRepo, serverRepo } = buildDeps({ findById: () => buildWindow({ workerType: 'codex' }) });
      const driver = {
        paneCommandByHandle: async () => 'node',
        captureScreen: async () => ({ code: 0, stderr: '', stdout: CODEX_SCREEN }),
        caps: { copyMode: true },
        listAllPanes: async () => [buildPane()],
        sendTextToHandle: async () => { order.push('sendTextToHandle'); },
        sendKeysToHandle: async () => { order.push('sendKeysToHandle'); },
        isPaneInModeByHandle: async () => false,
        cancelPaneModeByHandle: async () => { order.push('cancelPaneModeByHandle'); },
      } as unknown as IMuxClient;
      const registry = { resolve: () => driver, resolveKind: () => driver } as unknown as MuxDriverRegistry;
      const wait = async (ms: number) => { order.push(`wait:${ms}`); };
      const service = new WindowInputService(windowRepo, registry, serverRepo, transportStub, wait);
      const result = await service.sendInput(42, asPaneHandle('%1'), 'reply with OK only', null);
      expect(result).toBe('ok');
      expect(order).toEqual(['sendTextToHandle', 'wait:200', 'sendKeysToHandle']);
    });

    it('cancels copy-mode before sending when the pane is in_mode (Issue #69 T12)', async () => {
      const order: string[] = [];
      const { windowRepo, serverRepo } = buildDeps();
      const driver = {
        paneCommandByHandle: async () => 'node',
        captureScreen: async () => ({ code: 0, stderr: '', stdout: CLAUDE_SCREEN }),
        caps: { copyMode: true },
        listAllPanes: async () => [buildPane()],
        isPaneInModeByHandle: async () => true,
        cancelPaneModeByHandle: async () => { order.push('cancelPaneModeByHandle'); },
        sendTextToHandle: async () => { order.push('sendTextToHandle'); },
        sendKeysToHandle: async () => { order.push('sendKeysToHandle'); },
      } as unknown as IMuxClient;
      const registry = { resolve: () => driver, resolveKind: () => driver } as unknown as MuxDriverRegistry;
      const wait = async (ms: number) => { order.push(`wait:${ms}`); };
      const service = new WindowInputService(windowRepo, registry, serverRepo, transportStub, wait);
      const result = await service.sendInput(42, asPaneHandle('%1'), 'echo hello', null);
      expect(result).toBe('ok');
      expect(order).toEqual(['cancelPaneModeByHandle', 'wait:100', 'sendTextToHandle', 'sendKeysToHandle']);
    });

    it('does not cancel copy-mode when the pane is not in_mode', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ isPaneInModeByHandle: async () => false });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendInput(42, asPaneHandle('%1'), 'echo hello', null);
      expect(result).toBe('ok');
      expect(calls.cancelPaneModeByHandle).toEqual([]);
    });

    it('skips copy-mode check entirely when caps.copyMode is false', async () => {
      const isPaneInModeByHandle = vi.fn(async () => true);
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ isPaneInModeByHandle, copyMode: false });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendInput(42, asPaneHandle('%1'), 'echo hello', null);
      expect(result).toBe('ok');
      expect(isPaneInModeByHandle).not.toHaveBeenCalled();
      expect(calls.cancelPaneModeByHandle).toEqual([]);
    });
  });

  describe('sendSignal', () => {
    it('returns window_not_found when the window does not exist', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ findById: () => undefined });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendSignal(42, asPaneHandle('%1'), 'interrupt');
      expect(result).toBe('window_not_found');
    });

    it('returns pane_not_found when the pane no longer exists', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ listAllPanes: async () => [] });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendSignal(42, asPaneHandle('%1'), 'interrupt');
      expect(result).toBe('pane_not_found');
    });

    it('returns pane_not_found when the pane exists but belongs to a different window (cross-window attack)', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({
        listAllPanes: async () => [buildPane({ paneId: '%1', sessionName: 'other', windowIndex: 0 })],
      });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendSignal(42, asPaneHandle('%1'), 'interrupt');
      expect(result).toBe('pane_not_found');
    });

    it('resolves the interrupt key from the workerType profile (claude -> Escape)', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ findById: () => buildWindow({ workerType: 'claude' }) });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendSignal(42, asPaneHandle('%1'), 'interrupt');
      expect(result).toBe('ok');
      expect(calls.sendKeysToHandle).toEqual([[LOCAL_SERVER, '%1', ['Escape']]]);
    });

    it('defaults to C-c when workerType has no transcript profile (e.g. generic)', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ findById: () => buildWindow({ workerType: 'generic' }) });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendSignal(42, asPaneHandle('%1'), 'interrupt');
      expect(result).toBe('ok');
      expect(calls.sendKeysToHandle).toEqual([[LOCAL_SERVER, '%1', ['C-c']]]);
    });

    it('defaults to C-c when workerType is null (plain terminal window)', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ findById: () => buildWindow({ workerType: null }) });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendSignal(42, asPaneHandle('%1'), 'interrupt');
      expect(result).toBe('ok');
      expect(calls.sendKeysToHandle).toEqual([[LOCAL_SERVER, '%1', ['C-c']]]);
    });

    it('sends the explicitly given key for action:"key"', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps();
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendSignal(42, asPaneHandle('%1'), 'key', 'C-c');
      expect(result).toBe('ok');
      expect(calls.sendKeysToHandle).toEqual([[LOCAL_SERVER, '%1', ['C-c']]]);
    });

    it('cancels copy-mode before sending the signal when the pane is in_mode (Issue #69 T12)', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ isPaneInModeByHandle: async () => true });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendSignal(42, asPaneHandle('%1'), 'interrupt');
      expect(result).toBe('ok');
      expect(calls.cancelPaneModeByHandle).toEqual([[LOCAL_SERVER, '%1']]);
    });

    it('does not cancel copy-mode when the pane is not in_mode', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ isPaneInModeByHandle: async () => false });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      const result = await service.sendSignal(42, asPaneHandle('%1'), 'interrupt');
      expect(result).toBe('ok');
      expect(calls.cancelPaneModeByHandle).toEqual([]);
    });
  });
  describe('resolvePaneIndex', () => {
    it('paneId に対応する tmux ペイン index を返す', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({
        listAllPanes: async () => [buildPane({ paneId: '%1', paneIndex: 0 }), buildPane({ paneId: '%2', paneIndex: 3 })],
      });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      expect(await service.resolvePaneIndex(42, asPaneHandle('%2'))).toBe(3);
    });

    it('ウィンドウが無ければ window_not_found', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ findById: () => undefined });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      expect(await service.resolvePaneIndex(42, asPaneHandle('%1'))).toBe('window_not_found');
    });

    it('別ウィンドウのペインは pane_not_found（帰属していない paneId を index へ解決しない）', async () => {
      const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({
        listAllPanes: async () => [buildPane({ paneId: '%9', sessionName: 'other', windowIndex: 7 })],
      });
      const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
      expect(await service.resolvePaneIndex(42, asPaneHandle('%9'))).toBe('pane_not_found');
    });
  });
});

describe('WindowInputService on a server holding tmux and misao windows (#311)', () => {
  const MISAO_PANE = asPaneHandle('p_01M3XFD8H97JCPKS5Y5BH3JZQK');
  const MISAO_WINDOW = 'w_01M3XFD8H97JCPKS5Y5BH3JZQH';

  function mixedRegistry(misaoInMode?: boolean) {
    const sent: Array<[string, unknown]> = [];
    const tmux = {
      paneCommandByHandle: async () => 'node',
      captureScreen: async () => ({ code: 0, stderr: '', stdout: CLAUDE_SCREEN }),
      kind: 'tmux', caps: { copyMode: true }, supportsPaneLabels: false,
      listAllPanes: async () => [buildPane({ paneId: '%1' })],
      isPaneInModeByHandle: vi.fn(async () => true),
      cancelPaneModeByHandle: vi.fn(async () => { sent.push(['tmux:cancel', null]); }),
      sendTextToHandle: async (_s: unknown, h: string, t: string) => { sent.push([`tmux:${h}`, t]); },
      sendKeysToHandle: async (_s: unknown, h: string, k: string[]) => { sent.push([`tmux:${h}`, k]); },
    };
    // Same workspace name, window index and name as the tmux window: only its kind tells it apart.
    const misao = {
      paneCommandByHandle: async () => 'node',
      captureScreen: async () => ({ code: 0, stderr: '', stdout: CLAUDE_SCREEN }),
      kind: 'misao', caps: { copyMode: false }, supportsPaneLabels: true,
      listAllPanes: async () => [buildPane({ paneId: MISAO_PANE, ref: { kind: 'misao', workspace: 'main', window: MISAO_WINDOW } })],
      isPaneInModeByHandle: vi.fn(async () => { if (misaoInMode === undefined) throw new MuxOperationUnsupportedError('misao', 'isPaneInModeByHandle'); return misaoInMode; }),
      sendTextToHandle: async (_s: unknown, h: string, t: string) => { sent.push([`misao:${h}`, t]); },
      sendKeysToHandle: async (_s: unknown, h: string, k: string[]) => { sent.push([`misao:${h}`, k]); },
    };
    const registry = new MuxDriverRegistry();
    registry.register('tmux', tmux as unknown as IMuxClient);
    registry.register('misao', misao as unknown as IMuxClient);
    return { registry, tmux, misao, sent };
  }

  const serversOf = (defaultMux: 'tmux' | 'misao') => ({ findByName: () => ({ ...LOCAL_SERVER, defaultMux }) }) as unknown as IServerRepository;
  const tmuxWindowRepo = { findById: () => buildWindow({ tmuxTarget: 'main:0', muxRef: { kind: 'tmux', workspace: 'main', window: '0' }, workerType: 'claude' }) } as unknown as IWindowRepository;
  const misaoWindowRepo = { findById: () => buildWindow({ tmuxTarget: `main:${MISAO_WINDOW}`, muxRef: { kind: 'misao', workspace: 'main', window: MISAO_WINDOW }, workerType: 'claude' }) } as unknown as IWindowRepository;
  const noWait = async () => {};

  it('sends to a misao pane on a tmux-default server without asking misao about copy-mode', async () => {
    const { registry, misao, sent } = mixedRegistry();
    const service = new WindowInputService(misaoWindowRepo, registry, serversOf('tmux'), transportStub, noWait);
    expect(await service.sendInput(42, MISAO_PANE, 'hi', null)).toBe('ok');
    expect(misao.isPaneInModeByHandle).not.toHaveBeenCalled();
    expect(sent).toEqual([[`misao:${MISAO_PANE}`, 'hi'], [`misao:${MISAO_PANE}`, ['Enter']]]);
  });

  it('leaves copy-mode of a tmux pane on a misao-default server before sending', async () => {
    const { registry, tmux, sent } = mixedRegistry();
    const service = new WindowInputService(tmuxWindowRepo, registry, serversOf('misao'), transportStub, noWait);
    expect(await service.sendInput(42, asPaneHandle('%1'), 'hi', null)).toBe('ok');
    expect(tmux.cancelPaneModeByHandle).toHaveBeenCalledTimes(1);
    expect(sent[0]).toEqual(['tmux:cancel', null]);
  });

  it('refuses a misao pane of a same-named workspace for a tmux window (no input into another window)', async () => {
    const { registry, sent } = mixedRegistry();
    const service = new WindowInputService(tmuxWindowRepo, registry, serversOf('tmux'), transportStub, noWait);
    expect(await service.sendInput(42, MISAO_PANE, 'rm -rf', null)).toBe('pane_not_found');
    expect(await service.sendSignal(42, MISAO_PANE, 'interrupt')).toBe('pane_not_found');
    expect(sent).toEqual([]);
  });
});

const PICKER = fs.readFileSync(path.resolve(__dirname, '../../../../shared/src/__fixtures__/claude-2.1.263/blocked-ask-80x24.txt'), 'utf8');
const PICKER_FINGERPRINT = (readQuestionPicker(PICKER) as PickerScreen).fingerprint;
/** The same picker with the cursor on the second option (what an arrow key does). */
const PICKER_CURSOR_ON_SECOND = PICKER.replace('❯\x1b[39m \x1b[38;5;246m1.', ' \x1b[39m \x1b[38;5;246m1.').replace('  \x1b[38;5;246m2.\x1b[39m', '❯ \x1b[38;5;246m2.\x1b[39m');
/** Another question's picker, the same kind of screen. */
const OTHER_PICKER = PICKER.replace('あなたの好きな色はどれですか？', 'あなたの好きな色はどれですか？（複数）');

describe('WindowInputService.verifyAnswerScreen', () => {
  const verify = (opts: Parameters<typeof buildDeps>[0] & { captureCode?: number; fingerprint?: string; option?: number } = {}) => {
    const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps(opts);
    if (opts.captureCode !== undefined) {
      muxDriverRegistry.resolve(LOCAL_SERVER).captureScreen = async () => ({ code: opts.captureCode as number, stderr: '', stdout: '' });
    }
    return new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).verifyAnswerScreen(42, asPaneHandle('%1'), opts.fingerprint ?? PICKER_FINGERPRINT, opts.option ?? 1);
  };

  it('is ok when the pane shows the picker the sender saw (the same fingerprint) and the number is one of its options', async () => {
    expect(await verify({ screen: PICKER })).toEqual({ kind: 'ok' });
    expect(await verify({ screen: PICKER, option: 3 })).toEqual({ kind: 'ok' });
  });

  it('is still ok when only the cursor moved (the user pressed an arrow key in the terminal)', async () => {
    expect(PICKER_CURSOR_ON_SECOND).not.toBe(PICKER);
    expect(await verify({ screen: PICKER_CURSOR_ON_SECOND })).toEqual({ kind: 'ok' });
  });

  it('has the picker it read as `changed` when it is not the one the sender saw (nothing may be sent to it)', async () => {
    const result = await verify({ screen: OTHER_PICKER });
    expect(result.kind).toBe('changed');
    expect(result.kind === 'changed' && result.screen.question).toBe('あなたの好きな色はどれですか？（複数）');
    expect((await verify({ screen: PICKER, fingerprint: 'f'.repeat(64) })).kind).toBe('changed');
  });

  it('is changed when the picker shown now is not a plain single-select one, even for the fingerprint the sender holds', async () => {
    const multi = PICKER.replace('☐ 好きな色', '← ☐ 好きな色  ✔ Submit →');
    const reading = readQuestionPicker(multi) as PickerScreen;
    expect(reading.shape).toBe('multiple_questions');
    expect((await verify({ screen: multi, fingerprint: reading.fingerprint })).kind).toBe('changed');
  });

  describe('the cursor on an item Claude Code adds, and a picker with too many options (read again just before the key)', () => {
    const RULE = '─'.repeat(60);
    const plain = (optionCount: number, cursorRow: number): string => {
      const rows = Array.from({ length: optionCount }, (_, index) => `${index + 1 === cursorRow ? '❯' : ' '} ${index + 1}. 選択肢${index + 1}`);
      const typeRow = `${optionCount + 1 === cursorRow ? '❯' : ' '} ${optionCount + 1}. Type something.`;
      const chatRow = `${optionCount + 2 === cursorRow ? '❯' : ' '} ${optionCount + 2}. Chat about this`;
      return [RULE, ' ☐ 見出し', '', 'どれですか？', '', ...rows, typeRow, RULE, chatRow, '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
    };
    const fingerprintOf = (screen: string): string => (readQuestionPicker(screen) as PickerScreen).fingerprint;

    it('is changed (nothing is sent) when the cursor is on Type something. or on Chat about this, even with the fingerprint the sender holds; with the cursor on an option it is ok', async () => {
      const onOption = plain(3, 2);
      expect(await verify({ screen: onOption, fingerprint: fingerprintOf(onOption), option: 2 })).toEqual({ kind: 'ok' });
      for (const cursorRow of [4, 5]) {
        const screen = plain(3, cursorRow);
        expect(fingerprintOf(screen)).toBe(fingerprintOf(onOption));
        const result = await verify({ screen, fingerprint: fingerprintOf(screen), option: 2 });
        expect(result).toMatchObject({ kind: 'changed', screen: { shape: 'cursor_on_added_item' } });
      }
    });

    it('is changed when the options are more than a digit key can pick (ten or more), even with the fingerprint the sender holds', async () => {
      const nine = plain(9, 1);
      expect(await verify({ screen: nine, fingerprint: fingerprintOf(nine), option: 9 })).toEqual({ kind: 'ok' });
      const ten = plain(10, 1);
      expect(await verify({ screen: ten, fingerprint: fingerprintOf(ten), option: 1 })).toMatchObject({ kind: 'changed' });
    });
  });

  it('refuses a number outside the options of the picker (the added items are not options)', async () => {
    expect(await verify({ screen: PICKER, option: 4 })).toEqual({ kind: 'option_out_of_range' });
    expect(await verify({ screen: PICKER, option: 5 })).toEqual({ kind: 'option_out_of_range' });
    expect(await verify({ screen: PICKER, option: 0 })).toEqual({ kind: 'option_out_of_range' });
  });

  it('is not a question screen when the pane shows something else', async () => {
    expect(await verify({ screen: CLAUDE_SCREEN })).toEqual({ kind: 'not_question_screen' });
  });

  it('is not a question screen when the pane fell back to a shell, even with the picker still on its screen', async () => {
    expect(await verify({ foreground: 'bash', screen: PICKER })).toEqual({ kind: 'not_question_screen' });
  });

  it('leaves copy mode before it reads the screen, and waits for nothing afterwards (the check is as close to the key as it can be)', async () => {
    const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ screen: PICKER, isPaneInModeByHandle: async () => true });
    const order: string[] = [];
    const driver = muxDriverRegistry.resolve(LOCAL_SERVER);
    const capture = driver.captureScreen.bind(driver);
    driver.cancelPaneModeByHandle = async () => { order.push('cancel'); };
    driver.captureScreen = async (...args: Parameters<typeof capture>) => { order.push('capture'); return capture(...args); };
    const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub, async () => { order.push('wait'); });
    expect(await service.verifyAnswerScreen(42, asPaneHandle('%1'), PICKER_FINGERPRINT, 1)).toEqual({ kind: 'ok' });
    expect(order).toEqual(['cancel', 'wait', 'capture']);
    expect(calls.sendKeysToHandle).toEqual([]);
  });

  describe('when the pane cannot tell its foreground command (a Windows misao pane)', () => {
    it('reads the screen: the picker is ok, another Claude screen is not a question screen', async () => {
      expect(await verify({ foreground: null, screen: PICKER })).toEqual({ kind: 'ok' });
      expect(await verify({ foreground: null, screen: CLAUDE_SCREEN })).toEqual({ kind: 'not_question_screen' });
    });

    it('still cannot be verified when the screen cannot be read', async () => {
      expect(await verify({ foreground: null, captureCode: 1 })).toEqual({ kind: 'screen_unavailable' });
    });

    it('does not read a pane known to run another agent', async () => {
      expect(await verify({ foreground: null, screen: PICKER, findById: () => buildWindow({ workerType: 'codex' }) })).toEqual({ kind: 'screen_unavailable' });
    });
  });

  it('cannot be verified when the foreground command is known and the pane is not known to be Claude', async () => {
    expect(await verify({ foreground: 'python', screen: PICKER, findById: () => buildWindow({ workerType: null }) })).toEqual({ kind: 'screen_unavailable' });
  });

  it('does not close the question for a screen that neither shows the picker nor shows something else for certain (a cut-off key hint)', async () => {
    const cut = PICKER.replace(/\s+$/, '').split('\n').slice(0, -1).concat('Enter to select · ↑/↓ to navi').join('\n');
    expect(await verify({ screen: cut })).toEqual({ kind: 'screen_unavailable' });
  });

  it('is unavailable, not changed, when the screen is a picker whose structure cannot be read (no top rule, a numbering that skips)', async () => {
    expect(await verify({ screen: PICKER.replace(/─{10,}/g, '') })).toEqual({ kind: 'screen_unavailable' });
    expect(await verify({ screen: PICKER.replace('3.\x1b[39m', '4.\x1b[39m') })).toEqual({ kind: 'screen_unavailable' });
  });

  it('cannot be verified when the screen cannot be read', async () => {
    expect(await verify({ captureCode: 1 })).toEqual({ kind: 'screen_unavailable' });
  });

  it('reports a window or pane that does not exist', async () => {
    expect(await verify({ findById: () => undefined })).toEqual({ kind: 'window_not_found' });
    expect(await verify({ listAllPanes: async () => [] })).toEqual({ kind: 'pane_not_found' });
  });
});

describe('WindowInputService.sendAnswerKey', () => {
  it('sends the key to the pane without listing panes or touching copy mode again (the check just before did)', async () => {
    const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ listAllPanes: async () => { throw new Error('must not list panes'); }, isPaneInModeByHandle: async () => { throw new Error('must not look at copy mode'); } });
    expect(await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).sendAnswerKey(42, asPaneHandle('%1'), '2')).toBe('ok');
    expect(calls.sendKeysToHandle).toEqual([[LOCAL_SERVER, '%1', ['2']]]);
  });

  it('reports a window that does not exist', async () => {
    const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ findById: () => undefined });
    expect(await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).sendAnswerKey(42, asPaneHandle('%1'), '1')).toBe('window_not_found');
  });
});

describe('WindowInputService.findPickerScreen', () => {
  const find = (opts: Parameters<typeof buildDeps>[0] = {}) => {
    const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps(opts);
    return new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).findPickerScreen(42);
  };

  it('returns the picker read and names the pane when the window has one pane and it shows the picker', async () => {
    const found = await find({ screen: PICKER });
    expect(found).toMatchObject({ kind: 'screen', paneIndex: 0, screen: { fingerprint: PICKER_FINGERPRINT, question: 'あなたの好きな色はどれですか？' } });
  });

  it('says a picker is showing but not where, when the window has several panes', async () => {
    const found = await find({ screen: PICKER, listAllPanes: async () => [buildPane(), buildPane({ paneId: '%2', paneIndex: 1 })] });
    expect(found).toEqual({ kind: 'absent' });
    const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ listAllPanes: async () => [buildPane(), buildPane({ paneId: '%2', paneIndex: 1 })] });
    muxDriverRegistry.resolve(LOCAL_SERVER).captureScreen = async (_server, handle) => ({ code: 0, stderr: '', stdout: handle === '%2' ? PICKER : CLAUDE_SCREEN });
    expect(await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).findPickerScreen(42)).toMatchObject({ kind: 'screen', paneIndex: null });
  });

  it('finds none when two panes show a picker (it is not known which one the question is in)', async () => {
    expect(await find({ screen: PICKER, listAllPanes: async () => [buildPane(), buildPane({ paneId: '%2', paneIndex: 1 })] })).toEqual({ kind: 'absent' });
  });

  it('finds none when the screen is a picker whose structure cannot be read', async () => {
    expect(await find({ screen: PICKER.replace('3.\x1b[39m', '4.\x1b[39m') })).toEqual({ kind: 'absent' });
  });

  it('finds no picker on another screen, or when the pane is a shell', async () => {
    expect(await find({ screen: CLAUDE_SCREEN })).toEqual({ kind: 'absent' });
    expect(await find({ foreground: 'bash', screen: PICKER })).toEqual({ kind: 'absent' });
  });

  it('only looks: it does not leave copy mode', async () => {
    const { windowRepo, muxDriverRegistry, serverRepo, calls } = buildDeps({ screen: PICKER, isPaneInModeByHandle: async () => true });
    await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).findPickerScreen(42);
    expect(calls.cancelPaneModeByHandle).toEqual([]);
  });

  it('reports a window that does not exist', async () => {
    expect(await find({ findById: () => undefined })).toBe('window_not_found');
  });
});

describe('WindowInputService.probeQuestionScreen', () => {
  const probe = (opts: Parameters<typeof buildDeps>[0] = {}, paneIndex: number | null = null, transport = transportStub) => {
    const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps(opts);
    return new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transport).probeQuestionScreen(42, paneIndex);
  };
  const panes = (count: number) => async () => Array.from({ length: count }, (_, index) => buildPane({ paneId: `%${index + 1}`, paneIndex: index }));

  it('is shown, with the picker read, when a pane shows a picker (whichever question it is: the screen is the truth)', async () => {
    expect(await probe({ screen: PICKER })).toMatchObject({ kind: 'shown', screen: { fingerprint: PICKER_FINGERPRINT } });
    expect(await probe({ screen: OTHER_PICKER })).toMatchObject({ kind: 'shown', screen: { question: 'あなたの好きな色はどれですか？（複数）' } });
  });

  it('is ended when every pane is a bare shell, and gone when the panes certainly show no picker but are not all shells', async () => {
    expect(await probe({ foreground: 'bash', screen: PICKER })).toEqual({ kind: 'ended' });
    expect(await probe({ screen: CLAUDE_SCREEN })).toEqual({ kind: 'gone' });
  });

  it('is unreadable when a picker is on the screen but cannot be read, and unknown for an unreadable screen and a pane that is not known to be Claude', async () => {
    expect(await probe({ screen: PICKER.replace('3.\x1b[39m', '4.\x1b[39m') })).toEqual({ kind: 'unreadable' });
    expect(await probe({ screen: PICKER.replace(/\s+$/, '').split('\n').slice(0, -1).concat('Enter to select · ↑/↓ to navi').join('\n') })).toEqual({ kind: 'unknown' });
    expect(await probe({ foreground: 'python', screen: PICKER, findById: () => buildWindow({ workerType: null }) })).toEqual({ kind: 'unknown' });
  });

  it('is unknown when one pane is a shell and another cannot be told, and for a window with no panes', async () => {
    expect(await probe({ screen: PICKER.replace('3.\x1b[39m', '4.\x1b[39m'), listAllPanes: async () => [buildPane(), buildPane({ paneId: '%2', paneIndex: 1 })] })).not.toMatchObject({ kind: 'shown' });
    expect(await probe({ listAllPanes: async () => [] })).toEqual({ kind: 'unknown' });
  });

  it('is never gone or ended when some panes were not looked at (a ninth pane may hold the picker), and finds a picker in the question\'s own pane first', async () => {
    expect(await probe({ foreground: 'bash', listAllPanes: panes(9) })).toEqual({ kind: 'unknown' });
    expect(await probe({ screen: CLAUDE_SCREEN, listAllPanes: panes(9) })).toEqual({ kind: 'unknown' });
    const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ listAllPanes: panes(9) });
    const driver = muxDriverRegistry.resolve({} as ServerConfig);
    driver.captureScreen = async (_server, handle) => ({ code: 0, stderr: '', stdout: handle === '%9' ? PICKER : CLAUDE_SCREEN });
    expect(await new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub).probeQuestionScreen(42, 8)).toMatchObject({ kind: 'shown', screen: { fingerprint: PICKER_FINGERPRINT } });
  });

  it('stops at the question\'s own pane once it reads the picker there (the other panes are not read), but reads every pane to judge gone or ended', async () => {
    const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ listAllPanes: panes(4) });
    const captured: string[] = [];
    muxDriverRegistry.resolve(LOCAL_SERVER).captureScreen = async (_server, handle) => { captured.push(handle); return { code: 0, stderr: '', stdout: handle === '%2' ? PICKER : CLAUDE_SCREEN }; };
    const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
    expect(await service.probeQuestionScreen(42, 1)).toMatchObject({ kind: 'shown' });
    expect(captured).toEqual(['%2']);
    captured.length = 0;
    expect(await service.probeQuestionScreen(42, 3)).toEqual({ kind: 'unreadable' });
    expect(captured).toHaveLength(4);
  });

  it('counts only the question\'s own pane as showing it: a picker in another pane is not shown', async () => {
    const { windowRepo, muxDriverRegistry, serverRepo } = buildDeps({ listAllPanes: panes(2) });
    muxDriverRegistry.resolve(LOCAL_SERVER).captureScreen = async (_server, handle) => ({ code: 0, stderr: '', stdout: handle === '%2' ? PICKER : CLAUDE_SCREEN });
    const service = new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportStub);
    expect(await service.probeQuestionScreen(42, 0)).toEqual({ kind: 'unreadable' });
    expect(await service.probeQuestionScreen(42, 1)).toMatchObject({ kind: 'shown' });
  });

  it('decides the worker type once for the whole look, not once per pane', async () => {
    const listProcesses = vi.fn(async () => []);
    const transport = { getTransport: () => ({ listProcesses }) } as unknown as typeof transportStub;
    expect(await probe({ foreground: null, screen: CLAUDE_SCREEN, listAllPanes: panes(3), findById: () => buildWindow({ workerType: null }) }, null, transport)).toEqual({ kind: 'gone' });
    expect(listProcesses).toHaveBeenCalledTimes(1);
  });

  it('reports a window that does not exist', async () => {
    expect(await probe({ findById: () => undefined })).toBe('window_not_found');
  });
});
