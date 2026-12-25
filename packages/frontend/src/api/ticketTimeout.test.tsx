// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import { setUiToken } from './token';
import { openSocket, TICKET_TIMEOUT_MS } from './wsUrl';
import { useNotificationChannel } from '../hooks/useNotificationChannel';
import TaskLogView from '../components/TaskLogView';
import XTermView from '../components/XTermView';
import BrowserView from '../components/BrowserView';

// A hub that accepts the ticket request and never answers: nothing on the screen may wait for it for ever.

vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80; rows = 24; options = {}; textarea = null; element = null;
    buffer = { active: {} }; parser = { registerOscHandler: () => ({ dispose() {} }) };
    loadAddon() {} open() {} write() {} focus() {} dispose() {} refresh() {} scrollToBottom() {}
    onData() { return { dispose() {} }; }
    onScroll() { return { dispose() {} }; }
    onSelectionChange() { return { dispose() {} }; }
    attachCustomKeyEventHandler() {}
    hasSelection() { return false; }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('../components/TerminalBackdrop', () => ({ default: () => null }));
vi.mock('../hooks/useHotkeys', () => ({ useHotkeyDispatch: () => () => false, useHotkeyLabel: () => '', useHotkeys: () => {}, useOverlayStack: () => {} }));
vi.mock('../hooks/useSupervisedLoadingOverlay', () => ({ useSupervisedLoadingOverlay: () => ({ mounted: false, markConnected: vi.fn() }) }));
vi.mock('../hooks/useTerminalTheme', () => ({ useTerminalTheme: () => ({ xtermTheme: {} }) }));
vi.mock('../hooks/useTmuxTouchScroll', () => ({ useTmuxTouchScroll: () => {} }));
vi.mock('../hooks/useVirtualKeyboard', () => ({ useVirtualKeyboard: () => false }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

/** The signal of every ticket request; other requests answer with an empty list. */
let requests: { mode: string | null; signal: AbortSignal }[];
const signals = (mode: string | null) => requests.filter((r) => r.mode === mode).map((r) => r.signal);
const sockets = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  requests = [];
  setUiToken('a'.repeat(64));
  vi.stubGlobal('WebSocket', sockets);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('fetch', vi.fn((url: string, options?: RequestInit) => {
    if (url !== '/api/ws-ticket') return Promise.resolve(new Response('[]', { status: 200 }));
    const signal = options!.signal!;
    requests.push({ mode: (JSON.parse(options!.body as string) as { mode: string | null }).mode, signal });
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sockets.mockClear();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function Notifications() {
  useNotificationChannel({});
  return null;
}

describe('a ticket request that never answers', () => {
  it('fails after the time limit, and is ended when the caller gives up', async () => {
    const onFailure = vi.fn();
    openSocket({ mode: 'events' }, { onSocket: vi.fn(), onFailure });
    await pass(TICKET_TIMEOUT_MS);
    expect(onFailure).toHaveBeenCalledWith(false);

    const cancel = openSocket({ mode: 'events' }, { onSocket: vi.fn(), onFailure });
    cancel();
    expect(signals('events')[1].aborted).toBe(true);
    await pass(TICKET_TIMEOUT_MS);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['notifications', 'events', <Notifications />],
    ['the task log', 'task-logs', <TaskLogView taskId={1} />],
    ['the terminal', null, <XTermView serverName="local" target="main:1" />],
  ])('is retried by %s, and ended when it is left', async (_name, mode, view) => {
    const { unmount } = render(view);
    await pass(500);
    expect(signals(mode)).toHaveLength(1);
    await pass(TICKET_TIMEOUT_MS + 5000);
    expect(signals(mode).length).toBeGreaterThanOrEqual(2);
    expect(signals(mode)[0].aborted).toBe(true);
    unmount();
    expect(requests.every((r) => r.signal.aborted)).toBe(true);
    expect(sockets).not.toHaveBeenCalled();
  });

  it('ends in the error state of the browser view, which does not reconnect by itself', async () => {
    const { unmount, container } = render(<BrowserView serverName="local" groupId="default" />);
    await pass(0);
    await pass(TICKET_TIMEOUT_MS);
    expect(signals('browser')[0].aborted).toBe(true);
    expect(container.innerHTML).toMatch(/エラー|Error/);
    unmount();
    expect(sockets).not.toHaveBeenCalled();
  });
});
