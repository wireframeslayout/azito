import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import XTermView from './XTermView';

const m = vi.hoisted(() => ({
  term: null as any, socket: null as any, resize: null as null | ((e: unknown[]) => void), toast: vi.fn(),
  overlay: { mounted: false, fadingOut: false, phase: 'connecting', agentToken: null as string | null, markConnected: vi.fn(), handleTransitionEnd: vi.fn() },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80; rows = 24; options = {};
    key: (e: KeyboardEvent) => boolean = () => true;
    data: (d: string) => void = () => {};
    selection = '';
    focus = vi.fn(); write = vi.fn(); open() {} dispose() {} loadAddon() {}
    clearSelection = vi.fn();
    hasSelection() { return this.selection !== ''; }
    getSelection() { return this.selection; }
    attachCustomKeyEventHandler(h: (e: KeyboardEvent) => boolean) { this.key = h; }
    onData(h: (d: string) => void) { this.data = h; return { dispose() {} }; }
    constructor() { m.term = this; }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('../api/wsUrl', () => ({
  openSocket: (_params: unknown, { onSocket }: { onSocket: (s: unknown) => void }) => {
    m.socket = { readyState: 1, send: vi.fn(), close: vi.fn() };
    onSocket(m.socket);
    return () => {};
  },
}));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: m.toast }) }));
vi.mock('./TerminalBackdrop', () => ({ default: () => null }));
vi.mock('../hooks/useHotkeys', () => ({ useHotkeyDispatch: () => ({ dispatchFromTerminal: () => false }) }));
vi.mock('../lib/hotkeys/terminalDispatch', () => ({ shouldHandleTerminalKey: () => false }));
vi.mock('../hooks/useSupervisedLoadingOverlay', () => ({ useSupervisedLoadingOverlay: () => m.overlay }));
vi.mock('../hooks/useTerminalTheme', () => ({ useTerminalTheme: () => ({ xtermTheme: {} }) }));
vi.mock('../hooks/useTmuxTouchScroll', () => ({ useTmuxTouchScroll: () => {} }));
vi.mock('../hooks/useVirtualKeyboard', () => ({ useVirtualKeyboard: () => false, KEYBOARD_HEIGHT_THRESHOLD: 100 }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

const writeText = vi.fn(async (_text: string) => {});
beforeEach(() => {
  m.socket = null; m.term = null;
  m.overlay.mounted = false; m.overlay.agentToken = null; m.overlay.phase = 'connecting';
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  vi.stubGlobal('ResizeObserver', class { constructor(cb: (e: unknown[]) => void) { m.resize = cb; } observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

const connected = async () => {
  const view = render(<XTermView serverName="local" target="main:1" />);
  await vi.waitFor(() => expect(m.socket?.onopen).toBeTypeOf('function'));
  act(() => m.socket.onopen());
  return { ...view, area: view.container.querySelector<HTMLElement>('[tabindex="0"]')! };
};

it('P0068: 接続直後は自動でフォーカスし、端末を押すとフォーカスが戻る', async () => {
  const { area } = await connected();
  expect(m.term.focus).toHaveBeenCalledTimes(1);
  fireEvent.mouseDown(area);
  expect(m.term.focus).toHaveBeenCalledTimes(2);
});

it('P0069: 選択があれば Ctrl+C / Cmd+C でコピーし、無ければ端末へ渡して割り込みになる', async () => {
  await connected();
  expect(m.term.key(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }))).toBe(true);
  act(() => m.term.data('\x03'));
  expect(m.socket.send).toHaveBeenLastCalledWith('\x03');
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    m.term.selection = 'picked';
    expect(m.term.key(new KeyboardEvent('keydown', { key: 'c', ...modifier }))).toBe(false);
    expect(writeText).toHaveBeenLastCalledWith('picked');
  }
  expect(writeText).toHaveBeenCalledTimes(2);
});

it('P0070: 貼り付けた文字を端末へ送る', async () => {
  const { area } = await connected();
  expect(m.term.key(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true }))).toBe(false);
  fireEvent.paste(area, { clipboardData: { getData: () => 'pasted text' } });
  expect(m.socket.send).toHaveBeenCalledWith('pasted text');
  expect(m.socket.send.mock.calls.filter((c: string[]) => c[0] === 'pasted text')).toHaveLength(1);
});

it('P0071: 端末の中のプログラムの OSC52 をクリップボードへ入れる', async () => {
  await connected();
  act(() => m.socket.onmessage({ data: `\x1b]52;c;${btoa('from the program')}\x07` }));
  expect(writeText).toHaveBeenCalledWith('from the program');
});

it('P0073: 大きさが変わると桁数・行数を送り直す', async () => {
  await connected();
  m.socket.send.mockClear();
  m.term.cols = 100; m.term.rows = 30;
  act(() => m.resize!([{ contentRect: { width: 800, height: 600 } }]));
  await vi.waitFor(() => expect(m.socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'resize', cols: 100, rows: 30 })));
});

it.each([
  ['connecting', null, 'terminal.connecting'],
  ['launching', 'claude', 'terminal.launchingClaude'],
  ['launching', 'codex', 'terminal.launchingCodex'],
  ['timeout', null, 'terminal.launchTimeout'],
])('P0077: 覆いは %s (%s) を示し、覆いが外れると消える', async (phase, agentToken, text) => {
  Object.assign(m.overlay, { mounted: true, phase, agentToken });
  const view = await connected();
  expect(screen.getByRole('status')).toHaveTextContent(text);
  act(() => m.socket.onmessage({ data: 'x' }));
  expect(m.overlay.markConnected).toHaveBeenCalled();
  m.overlay.mounted = false;
  view.rerender(<XTermView serverName="local" target="main:1" />);
  expect(screen.queryByRole('status')).toBeNull();
});
