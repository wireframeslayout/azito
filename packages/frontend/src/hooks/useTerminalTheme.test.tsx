// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TerminalThemeProvider, useTerminalTheme } from './useTerminalTheme';

vi.mock('../lib/imageStore', () => ({ loadImage: async () => null, saveImage: vi.fn(), deleteImage: vi.fn() }));

const styleOf = (name: string) => document.documentElement.style.getPropertyValue(name);

let theme: ReturnType<typeof useTerminalTheme>;
function Probe() {
  theme = useTerminalTheme();
  return null;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('TerminalThemeProvider text colors', () => {
  it('sets them only while the theme paints the whole app', () => {
    const { unmount } = render(<TerminalThemeProvider><Probe /></TerminalThemeProvider>);
    act(() => theme.updateBackground({ scope: 'app' }));
    expect(styleOf('--text')).toMatch(/^rgb\(/);
    expect(styleOf('--text-dim')).toMatch(/^rgb\(/);

    act(() => theme.updateBackground({ scope: 'terminal' }));
    expect(styleOf('--text')).toBe('');
    expect(styleOf('--text-dim')).toBe('');

    act(() => theme.updateBackground({ scope: 'app' }));
    unmount();
    expect(styleOf('--text')).toBe('');
    expect(styleOf('--text-dim')).toBe('');
  });
});
