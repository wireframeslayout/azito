// @vitest-environment jsdom
import { render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import '../i18n';
import XTermView from './XTermView';

const bundled = vi.hoisted(() => ({ loaded: false }));
vi.mock('@xterm/xterm/css/xterm.css', () => { bundled.loaded = true; return {}; });
// The terminal itself is not under test: it throws as soon as it is built, after the stylesheet is loaded.
vi.mock('@xterm/xterm', () => ({ Terminal: class { constructor() { throw new Error('no terminal in this test'); } } }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('./TerminalBackdrop', () => ({ default: () => null }));
vi.mock('../hooks/useHotkeys', () => ({ useHotkeyDispatch: () => () => false }));
vi.mock('../hooks/useSupervisedLoadingOverlay', () => ({ useSupervisedLoadingOverlay: () => ({ visible: false, markConnected: vi.fn() }) }));
vi.mock('../hooks/useTerminalTheme', () => ({ useTerminalTheme: () => ({ xtermTheme: {} }) }));
vi.mock('../hooks/useTmuxTouchScroll', () => ({ useTmuxTouchScroll: () => {} }));
vi.mock('../hooks/useVirtualKeyboard', () => ({ useVirtualKeyboard: () => false }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

describe('端末の CSS', () => {
  it('CDN ではなく同梱の xterm.css を読む', async () => {
    const onConnectTimeout = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<XTermView serverName="local" target="main:1" onConnectTimeout={onConnectTimeout} />);
    await waitFor(() => expect(onConnectTimeout).toHaveBeenCalled());
    expect(bundled.loaded).toBe(true);
    expect(document.querySelector('link[rel="stylesheet"]')).toBeNull();
  });
});
