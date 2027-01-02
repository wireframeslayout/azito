import { describe, expect, it } from 'vitest';
import { PRESET_THEMES } from './presets';
import { appTextColors, floatingTextColor, markdownLinkColor, SURFACE_MIX as mixes, underlineColor } from './textColors';
import { pickUiAccent } from '../hooks/useTerminalTheme';
import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');

function rgb(hex: string): number[] {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}
function luminance(color: number[]): number {
  return color.reduce((sum, v, i) => {
    const c = v / 255;
    return sum + (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i];
  }, 0);
}
function ratio(a: number[], b: number[]): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const blend = (a: number[], b: number[], amount: number) => a.map((v, i) => v * (1 - amount) + b[i] * amount);
const channels = (color: string) => color.match(/\d+/g)!.map(Number);

/** The share a surface mixes in, as global.css declares it (not as the implementation believes it). */
function cssShare(declaration: RegExp): number {
  return Number(css.match(declaration)![1]) / 100;
}
const fgShare = (token: string) => cssShare(new RegExp(`${token}:\\s*color-mix\\(in srgb, var\\(--surface-fg\\)\\s+(\\d+)%,\\s+var\\(--surface-base\\)\\)`));
const appScope = css.match(/:root\[data-bg-scope="app"\] \{([^}]*)\}/)![1];
const cssMixes = {
  bg: fgShare('--bg'),
  card: fgShare('--bg-card'),
  input: fgShare('--input-bg'),
  solid: fgShare('--bg-solid'),
  elevated: fgShare('--bg-elevated'),
  inputActive: fgShare('--input-bg-active'),
  hover: Number(appScope.match(/--bg-hover:\s*color-mix\(in srgb, var\(--surface-fg\) (\d+)%, transparent\)/)![1]) / 100,
  accent: cssShare(/--accent-a15:\s*color-mix\(in srgb, var\(--surface-accent\) (\d+)%, transparent\)/),
};

function surfacesOf(background: string, foreground: string, accent: string) {
  const base = rgb(background), fg = rgb(foreground);
  const tone = (amount: number) => blend(base, fg, amount);
  const card = tone(cssMixes.card), elevated = tone(cssMixes.elevated);
  const lit = (surface: number[]) => [blend(surface, fg, cssMixes.hover), blend(surface, rgb(accent), cssMixes.accent)];
  return {
    resting: [tone(cssMixes.bg), card, tone(cssMixes.input)],
    raised: [tone(cssMixes.inputActive), tone(cssMixes.solid), elevated, ...lit(card), ...lit(elevated)],
  };
}

it('mixes the surfaces as global.css does', () => {
  const { inputActive, ...declared } = cssMixes;
  expect(mixes).toEqual(declared);
});

describe('appTextColors', () => {
  it.each(PRESET_THEMES)('$name: readable at rest and raised, body clearly stronger than dim', ({ palette }) => {
    const accent = pickUiAccent(palette);
    const colors = appTextColors(palette.background, palette.foreground, accent)!;
    const text = channels(colors.text), dim = channels(colors.textDim);
    const raisedDim = channels(floatingTextColor(palette.background, palette.foreground, accent)!);
    const { resting, raised } = surfacesOf(palette.background, palette.foreground, accent);
    for (const surface of resting) {
      expect(ratio(dim, surface)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(text, surface) / ratio(dim, surface)).toBeGreaterThanOrEqual(1.5);
    }
    for (const surface of raised) {
      expect(ratio(raisedDim, surface)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(text, surface)).toBeGreaterThanOrEqual(ratio(raisedDim, surface));
    }
  });
  it('keeps the default theme looking as before', () => {
    const { palette } = PRESET_THEMES[0];
    const colors = appTextColors(palette.background, palette.foreground, pickUiAccent(palette))!;
    expect(colors.text).toBe('rgb(230, 237, 243)');
    channels(colors.textDim).forEach((v, i) => expect(Math.abs(v - rgb('#8b949e')[i])).toBeLessThanOrEqual(8));
  });
  it('leaves other CSS colors to the CSS tokens', () => {
    expect(appTextColors('black', 'white', '#000')).toBeNull();
  });
});

/** The selectors global.css switches to the floating dim text in a whole-app theme. */
const raisedSelectors = css
  .match(/:root\[data-bg-scope="app"\] :where\(([^{]*)\)\s*\{\s*--text-dim:\s*var\(--floating-text\);\s*\}/)![1]
  .split(',')
  .map(selector => selector.trim());

// appTextColors reads only on resting surfaces, so every lighter one has to be listed.
it.each([
  '.raised-surface', '.raised-hover:hover', '.row-hover:hover', '.row-selected', '.list-row:hover:not(:disabled)',
  'input:hover', 'input:focus', 'select:hover', 'select:focus', 'textarea:hover', 'textarea:focus',
  '.option-row-choice.is-operable:hover',
])('switches the dim text on %s', (selector) => {
  expect(raisedSelectors).toContain(selector);
});

describe('segmented controls in a whole-app theme', () => {
  it('put a resting track under the segments', () => {
    expect(appScope).toContain('--segment-track: var(--input-bg);');
    expect(appScope).toContain('--segment-selected: var(--bg-elevated);');
    expect(appScope).toContain('--segment-selected-text: var(--text);');
    expect(css).toMatch(/\.azito-segmented button\[aria-pressed="true"\] \{[^}]*color: var\(--segment-selected-text\);/);
    expect(css).toMatch(/\.azito-segmented \{[^}]*background: var\(--segment-track\);/);
  });
  it.each(PRESET_THEMES)('$name: the unselected label reads on the track and stays well below the selected one', ({ palette }) => {
    const colors = appTextColors(palette.background, palette.foreground, pickUiAccent(palette))!;
    const track = blend(rgb(palette.background), rgb(palette.foreground), cssMixes.input);
    expect(ratio(channels(colors.textDim), track)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(channels(colors.text), channels(colors.textDim))).toBeGreaterThanOrEqual(1.5);
  });
});

describe('floatingTextColor', () => {
  it('accepts short hex colors and leaves other CSS colors to the CSS token', () => {
    expect(floatingTextColor('#fff', '#222', '#abc')).toBe(floatingTextColor('#ffffff', '#222222', '#aabbcc'));
    expect(floatingTextColor(' #ffffff ', ' #222222 ', ' #aabbcc ')).toBe(floatingTextColor('#ffffff', '#222222', '#aabbcc'));
    expect(floatingTextColor('white', 'black', '#000')).toBeNull();
  });
  const defaultBase = css.match(/--surface-base:\s*(#[\da-f]{6})/i)![1];
  const defaultFg = css.match(/--surface-fg:\s*(#[\da-f]{6})/i)![1];
  it.each(PRESET_THEMES)('$name: app and terminal surfaces stay readable', ({ palette }) => {
    const accent = pickUiAccent(palette);
    for (const [background, foreground] of [[palette.background, palette.foreground], [defaultBase, defaultFg]]) {
      const text = floatingTextColor(background, foreground, accent)!.match(/\d+/g)!.map(Number);
      const base = rgb(background), fg = rgb(foreground), accentRgb = rgb(accent);
      const mix = (a: number[], b: number[], amount: number) => a.map((v, i) => v * (1 - amount) + b[i] * amount);
      const elevated = mix(base, fg, cssMixes.elevated);
      const surfaces = [mix(base, fg, cssMixes.solid), elevated, mix(elevated, fg, cssMixes.hover), mix(elevated, accentRgb, cssMixes.accent)];
      for (const surface of surfaces) expect(ratio(text, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('keeps a light palette readable', () => {
    const text = floatingTextColor('#ffffff', '#222222', '#0055aa')!.match(/\d+/g)!.map(Number);
    const elevated = [255, 255, 255].map(v => v * (1 - cssMixes.elevated) + 34 * cssMixes.elevated);
    const highlighted = elevated.map((v, i) => v * (1 - cssMixes.accent) + [0, 85, 170][i] * cssMixes.accent);
    expect(ratio(text, highlighted)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('markdownLinkColor', () => {
  it.each(PRESET_THEMES)('$name: leaves the dark theme link color unchanged', ({ palette }) => {
    const accent = pickUiAccent(palette);
    const color = markdownLinkColor(palette.background, palette.foreground, accent)!;
    expect(color).toBe(`rgb(${rgb(accent).join(', ')})`);
  });

  it.each([
    ['white', '#ffffff', '#222222', '#0055aa'],
    ['warm light', '#f7f1e5', '#25221d', '#bd93f9'],
  ])('%s: derives an accessible link from the user palette', (_name, background, foreground, accent) => {
    const color = markdownLinkColor(background, foreground, accent)!;
    const base = rgb(background), fg = rgb(foreground);
    const tone = (amount: number) => blend(base, fg, amount);
    const surfaces = [
      ...surfacesOf(background, foreground, accent).resting,
      tone(cssMixes.solid), tone(cssMixes.elevated), tone(0.14),
    ];
    for (const surface of surfaces) expect(ratio(channels(color), surface)).toBeGreaterThanOrEqual(4.5);
    expect(css).toMatch(/\.md-content a \{ color: var\(--md-link\); text-decoration: none; \}/);
    expect(css).toMatch(/\.md-content a:hover \{ text-decoration: underline; \}/);
    expect(css).toMatch(/\.md-content blockquote a \{ text-decoration: underline; text-decoration-color: var\(--text-dim\); text-underline-offset: 0\.15em; \}/);
  });

  it('stays the color of the accent, not that of the words around it, where a pale accent has to be darkened', () => {
    const [red, green, blue] = channels(markdownLinkColor('#f7f1e5', '#25221d', '#bd93f9')!);
    // Links have no underline: a color of their own is all that tells them.
    expect(blue - green).toBeGreaterThan(40);
    expect(red).toBeGreaterThan(green);
  });

  it('uses the rendered app surface when a light palette only styles the terminal', () => {
    const accent = '#0055aa';
    expect(markdownLinkColor('#0d1117', '#e6edf3', accent)).toBe(`rgb(${rgb(accent).join(', ')})`);
  });
});

describe('underlineColor', () => {
  it.each(PRESET_THEMES)('$name: the line under a tab stands out 3:1 from every surface of a row of tabs', ({ palette }) => {
    const line = channels(underlineColor(palette.background, palette.foreground, pickUiAccent(palette))!);
    const tone = (amount: number) => blend(rgb(palette.background), rgb(palette.foreground), amount);
    const rows = [tone(cssMixes.bg), tone(cssMixes.card), tone(cssMixes.solid)];
    const hovered = rows.map((surface) => blend(surface, rgb(palette.foreground), cssMixes.hover));
    for (const surface of [...rows, ...hovered]) expect(ratio(line, surface)).toBeGreaterThanOrEqual(3);
  });

  it('keeps an accent that already stands out', () => {
    expect(underlineColor('#0d1117', '#e6edf3', '#58a6ff')).toBe('rgb(88, 166, 255)');
  });
});
