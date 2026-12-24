type Rgb = [number, number, number];

/**
 * The share of --surface-fg (accent: of --surface-accent) in each surface. Keep in sync with global.css:
 * bg = --bg, card = --bg-card, input = --input-bg, solid = --bg-solid, elevated = --bg-elevated,
 * hover = app-scope --bg-hover, accent = --accent-a15, the last two laid over a surface.
 */
export const SURFACE_MIX = { bg: 0.03, card: 0.09, input: 0.12, solid: 0.14, elevated: 0.19, hover: 0.13, accent: 0.15 } as const;

function parseHex(value: string): Rgb | null {
  value = value.trim();
  if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return null;
  const raw = value.slice(1);
  const hex = raw.length === 3 ? [...raw].map((c) => c + c).join('') : raw;
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  return a.map((v, i) => v + (b[i] - v) * amount) as Rgb;
}

function luminance(rgb: Rgb): number {
  return rgb.reduce((sum, channel, i) => {
    const v = channel / 255;
    return sum + (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i];
  }, 0);
}

function contrast(a: Rgb, b: Rgb): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The color nearest `from` on the way to `foreground` that reads on every surface; past `foreground`, on to black or white. */
function readableColor(surfaces: Rgb[], from: Rgb, foreground: Rgb): string {
  const minimumContrast = (color: Rgb) => Math.min(...surfaces.map(surface => contrast(color, surface)));
  const passes = (color: Rgb) => minimumContrast(color) >= 4.6;
  const black: Rgb = [0, 0, 0], white: Rgb = [255, 255, 255];
  const start = passes(foreground) ? from : foreground;
  const target = passes(foreground) ? foreground : minimumContrast(white) > minimumContrast(black) ? white : black;
  if (passes(start)) return toCss(start);
  let low = 0, high = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    if (passes(mix(start, target, mid))) high = mid;
    else low = mid;
  }
  return toCss(mix(start, target, high));
}

function toCss(color: Rgb): string {
  return `rgb(${color.map(Math.round).join(', ')})`;
}

function themeSurfaces(base: Rgb, fg: Rgb, accent: Rgb) {
  const tone = (amount: number) => mix(base, fg, amount);
  const hovered = (surface: Rgb) => mix(surface, fg, SURFACE_MIX.hover);
  const selected = (surface: Rgb) => mix(surface, accent, SURFACE_MIX.accent);
  const card = tone(SURFACE_MIX.card), elevated = tone(SURFACE_MIX.elevated);
  return {
    page: [tone(SURFACE_MIX.bg), card, tone(SURFACE_MIX.input), hovered(card), selected(card)],
    floating: [tone(SURFACE_MIX.solid), elevated, hovered(elevated), selected(elevated)],
  };
}

function parseTheme(background: string, foreground: string, accent: string) {
  const base = parseHex(background), fg = parseHex(foreground), accentRgb = parseHex(accent);
  if (!base || !fg || !accentRgb) return null;
  return { base, fg, ...themeSurfaces(base, fg, accentRgb) };
}

/** A muted theme color that remains readable on both opaque floating surfaces. */
export function floatingTextColor(background: string, foreground: string, accent: string): string | null {
  const theme = parseTheme(background, foreground, accent);
  return theme && readableColor(theme.floating, theme.base, theme.fg);
}

/**
 * --text and --text-dim for a theme that paints the whole app.
 * Surfaces are taken as opaque: a backdrop image behind the translucent ones can lower the real contrast.
 */
export function appTextColors(background: string, foreground: string, accent: string): { text: string; textDim: string } | null {
  const theme = parseTheme(background, foreground, accent);
  if (!theme) return null;
  return {
    // Body text is also written on floating surfaces, and must not end up fainter than their dim text.
    text: readableColor([...theme.page, ...theme.floating], theme.fg, theme.fg),
    textDim: readableColor(theme.page, theme.base, theme.fg),
  };
}
