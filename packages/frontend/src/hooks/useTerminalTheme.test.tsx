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
  const textColors = () => [styleOf('--text'), styleOf('--text-dim')];
  const renderInAppScope = () => {
    render(<TerminalThemeProvider><Probe /></TerminalThemeProvider>);
    act(() => theme.updateBackground({ scope: 'app' }));
  };

  it('follows the selected preset', () => {
    renderInAppScope();
    const before = textColors();
    act(() => theme.selectPreset('nord'));
    expect(textColors()[0]).not.toBe(before[0]);
    expect(textColors()[1]).not.toBe(before[1]);
  });

  it('follows the theme of the active project', () => {
    renderInAppScope();
    const global = textColors();
    act(() => theme.setProjectOverride('1', 'solarized-dark'));
    act(() => theme.setActiveProjectId('1'));
    expect(textColors()).not.toEqual(global);
    act(() => theme.setActiveProjectId(null));
    expect(textColors()).toEqual(global);
  });

  it('drops the previous values for a color it cannot read', () => {
    renderInAppScope();
    act(() => theme.updatePalette({ foreground: 'white' }));
    expect(textColors()).toEqual(['', '']);
  });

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
