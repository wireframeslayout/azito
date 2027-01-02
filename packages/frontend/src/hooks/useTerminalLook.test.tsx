// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TerminalBackdrop from '../components/TerminalBackdrop';
import { findPreset } from '../themes/presets';
import { ProjectTerminalLook, useTerminalLook, type TerminalLook } from './useTerminalLook';
import { TerminalThemeProvider, useTerminalTheme } from './useTerminalTheme';

vi.mock('../lib/imageStore', () => ({ loadImage: async () => null, saveImage: vi.fn(), deleteImage: vi.fn() }));

const NORD = findPreset('nord')!.palette;
const DRACULA = findPreset('dracula')!.palette;
const AURORA = findPreset('aurora')!.palette;

let theme: ReturnType<typeof useTerminalTheme>;
const looks = new Map<string, TerminalLook>();

function Probe({ name }: { name: string }) {
  looks.set(name, useTerminalLook());
  return <div data-testid={name}><TerminalBackdrop variant="terminal" /></div>;
}

function Screen() {
  theme = useTerminalTheme();
  return (
    <>
      <ProjectTerminalLook projectId={1}><Probe name="first" /></ProjectTerminalLook>
      <ProjectTerminalLook projectId={2}><Probe name="second" /></ProjectTerminalLook>
      <ProjectTerminalLook projectId={undefined}><Probe name="none" /></ProjectTerminalLook>
      <Probe name="outside" />
    </>
  );
}

const mount = () => render(<TerminalThemeProvider><Screen /></TerminalThemeProvider>);
const colors = (name: string) => {
  const { background, foreground, selectionBackground } = looks.get(name)!.xtermTheme;
  return { background, foreground, selectionBackground };
};
const colorsOf = (palette: typeof NORD) => ({ background: palette.background, foreground: palette.foreground, selectionBackground: palette.selectionBackground });
const painted = (view: ReturnType<typeof mount>, name: string) => view.getByTestId(name).querySelector('[data-terminal-backdrop]');
const rootStyle = () => document.documentElement.getAttribute('style');

const assign = () => act(() => {
  theme.setProjectOverride('1', 'nord');
  theme.setProjectOverride('2', 'dracula');
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  looks.clear();
});

describe('the look of a terminal inside a project', () => {
  it.each(['terminal', 'app'] as const)('colors each terminal by its project and leaves the screen alone (scope: %s)', (scope) => {
    const view = mount();
    act(() => { theme.selectPreset('github-dark'); theme.updateBackground({ scope }); });
    const screenColors = rootStyle();
    assign();

    expect(rootStyle()).toBe(screenColors);
    expect(colors('first')).toEqual(colorsOf(NORD));
    expect(colors('second')).toEqual(colorsOf(DRACULA));
    // Painted by the terminal itself, whatever stands behind it.
    expect(painted(view, 'first')).not.toBeNull();
    expect(painted(view, 'second')).not.toBeNull();
    expect(painted(view, 'none')).toBeNull();
    expect(painted(view, 'outside')).toBeNull();
    expect(looks.get('none')!.xtermTheme).toBe(looks.get('outside')!.xtermTheme);
  });

  it('keeps the background color under a see-through terminal, for reversed text', () => {
    mount();
    act(() => theme.setProjectOverride('1', 'aurora'));
    expect(looks.get('first')!.xtermTheme.background).toBe(`${AURORA.background}00`);
    expect(looks.get('first')!.backdrop.mode).toBe('gradient');
  });

  it('follows a change of the project theme at once, a light one too', () => {
    mount();
    assign();
    act(() => {
      theme.updateBackground({ mode: 'none' });
      theme.updatePalette({ background: '#fafafa', foreground: '#1f2328' });
      theme.saveAsCustomTheme('paper');
    });
    act(() => { theme.selectPreset('nord'); theme.setProjectOverride('1', 'user-paper'); });
    expect(colors('first')).toMatchObject({ background: '#fafafa', foreground: '#1f2328' });
    expect(colors('second')).toEqual(colorsOf(DRACULA));

    act(() => theme.setProjectOverride('1', null));
    expect(looks.get('first')!.isProjectLook).toBe(false);
    expect(colors('first')).toEqual(colors('outside'));
  });

  it('falls back to the screen where the assigned theme is gone', () => {
    localStorage.setItem('azito-terminal-theme', JSON.stringify({ version: 1, projectOverrides: { 1: 'user-deleted' } }));
    mount();
    expect(looks.get('first')!.isProjectLook).toBe(false);
  });

  it('gives the same look at another drawing, so xterm is not themed again', () => {
    mount();
    assign();
    const before = looks.get('first')!.xtermTheme;
    act(() => theme.setDesign('wired'));
    expect(looks.get('first')!.xtermTheme).toBe(before);
  });
});
