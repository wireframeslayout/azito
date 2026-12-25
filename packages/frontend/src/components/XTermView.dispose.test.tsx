// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import '../i18n';
import XTermView from './XTermView';

const { opened, disposed } = vi.hoisted(() => ({ opened: vi.fn(), disposed: vi.fn() }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    open = opened;
    dispose = disposed;
    loadAddon() {}
    attachCustomKeyEventHandler() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('../api/wsUrl', () => ({ openSocket: () => () => {} }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('./TerminalBackdrop', () => ({ default: () => null }));
vi.mock('../hooks/useHotkeys', () => ({ useHotkeyDispatch: () => () => false }));
vi.mock('../hooks/useSupervisedLoadingOverlay', () => ({ useSupervisedLoadingOverlay: () => ({ visible: false, markConnected: vi.fn() }) }));
vi.mock('../hooks/useTerminalTheme', () => ({ useTerminalTheme: () => ({ xtermTheme: {} }) }));
vi.mock('../hooks/useTmuxTouchScroll', () => ({ useTmuxTouchScroll: () => {} }));
vi.mock('../hooks/useVirtualKeyboard', () => ({ useVirtualKeyboard: () => false }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

it('disposes a terminal taken off the screen only after the timer xterm set when it opened has run', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  // xterm sets a 0 ms timer in `open` and reads its renderer there: disposed before it runs, it throws.
  const order: string[] = [];
  let takeOff = () => {};
  // Taken off the screen in the same task as it opened, as when another tab replaces it at once.
  opened.mockImplementation(() => { setTimeout(() => order.push('xterm timer')); queueMicrotask(() => takeOff()); });
  disposed.mockImplementation(() => { order.push('disposed'); });
  const view = render(<XTermView serverName="local" target="main:1" />);
  takeOff = () => view.unmount();
  await vi.waitFor(() => expect(disposed).toHaveBeenCalled());
  expect(order).toEqual(['xterm timer', 'disposed']);
  vi.unstubAllGlobals();
});
