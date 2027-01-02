type Rgb = [number, number, number];

/** --warning-a08. */
const WARNING_TINT = 0.08;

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

/**
 * The color nearest `from` on the way to `foreground` that reads on every surface (and satisfies `accept`);
 * past `foreground`, on to black or white.
 */
function readableColor(surfaces: Rgb[], from: Rgb, foreground: Rgb, accept: (color: Rgb) => boolean = () => true, least = 4.6): Rgb {
  const minimumContrast = (color: Rgb) => Math.min(...surfaces.map(surface => contrast(color, surface)));
  const passes = (color: Rgb) => minimumContrast(color) >= least && accept(color);
  const black: Rgb = [0, 0, 0], white: Rgb = [255, 255, 255];
  const start = passes(foreground) ? from : foreground;
  const target = passes(foreground) ? foreground : minimumContrast(white) > minimumContrast(black) ? white : black;
  if (passes(start)) return start;
  let low = 0, high = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    if (passes(mix(start, target, mid))) high = mid;
    else low = mid;
  }
  return mix(start, target, high);
}

function round(color: Rgb): Rgb {
  return color.map(Math.round) as Rgb;
}

function toCss(color: Rgb): string {
  return `rgb(${round(color).join(', ')})`;
}

function themeSurfaces(base: Rgb, fg: Rgb, accent: Rgb) {
  const tone = (amount: number) => mix(base, fg, amount);
  const hovered = (surface: Rgb) => mix(surface, fg, SURFACE_MIX.hover);
  const selected = (surface: Rgb) => mix(surface, accent, SURFACE_MIX.accent);
  const card = tone(SURFACE_MIX.card), elevated = tone(SURFACE_MIX.elevated);
  return {
    // At rest only: hovered and selected rows and lit fields switch their dim text to --floating-text (global.css).
    page: [tone(SURFACE_MIX.bg), card, tone(SURFACE_MIX.input)],
    floating: [tone(SURFACE_MIX.solid), elevated, hovered(elevated), selected(elevated)],
  };
}

function parseTheme(background: string, foreground: string, accent: string) {
  const base = parseHex(background), fg = parseHex(foreground), accentRgb = parseHex(accent);
  if (!base || !fg || !accentRgb) return null;
  return { base, fg, ...themeSurfaces(base, fg, accentRgb) };
}

/** A theme-derived Markdown link color readable on every surface used by Markdown cards. */
export function markdownLinkColor(background: string, foreground: string, accent: string): string | null {
  const theme = parseTheme(background, foreground, accent);
  if (!theme) return null;
  const base = theme.base, fg = theme.fg, accentRgb = parseHex(accent)!;
  const tone = (amount: number) => mix(base, fg, amount);
  const surfaces = [
    ...theme.page,
    tone(SURFACE_MIX.solid), tone(SURFACE_MIX.elevated),
    tone(0.14),
  ];
  if (luminance(base) < 0.5) return toCss(accentRgb);
  const accentContrast = Math.min(...surfaces.map((surface) => contrast(accentRgb, surface)));
  // Towards black, not the text's color: more of the accent's own color is left, by which a link is told.
  return toCss(accentContrast >= 4.6 ? accentRgb : readableColor(surfaces, accentRgb, [0, 0, 0]));
}

/** The warning color as text on a light tint of itself (the count pill), readable on every surface it stands on. */
export function warningTextColor(background: string, foreground: string, accent: string, warning: string): string | null {
  const theme = parseTheme(background, foreground, accent), warningRgb = parseHex(warning);
  if (!theme || !warningRgb) return null;
  const surfaces = [...theme.page, ...theme.floating].map((surface) => mix(surface, warningRgb, WARNING_TINT));
  // Towards black on a light theme, as a link: more of the color's own is left, by which it is told.
  const towards: Rgb = luminance(theme.base) < 0.5 ? theme.fg : [0, 0, 0];
  return toCss(readableColor(surfaces, warningRgb, towards));
}

/** The line under the chosen tab: the accent, made to stand out 3:1 from every surface a row of tabs has. */
export function underlineColor(background: string, foreground: string, accent: string): string | null {
  const theme = parseTheme(background, foreground, accent), accentRgb = parseHex(accent);
  if (!theme || !accentRgb) return null;
  const card = mix(theme.base, theme.fg, SURFACE_MIX.card);
  const rows = [mix(theme.base, theme.fg, SURFACE_MIX.bg), card, mix(theme.base, theme.fg, SURFACE_MIX.solid)];
  // A row at rest, and a tab with the pointer on it.
  const surfaces = [...rows, ...rows.map((surface) => mix(surface, theme.fg, SURFACE_MIX.hover))];
  const towards: Rgb = luminance(theme.base) < 0.5 ? theme.fg : [0, 0, 0];
  return toCss(readableColor(surfaces, accentRgb, towards, undefined, 3.05));
}

/** A muted theme color that remains readable on floating surfaces and on hovered or selected rows. */
export function floatingTextColor(background: string, foreground: string, accent: string): string | null {
  const theme = parseTheme(background, foreground, accent);
  return theme && toCss(readableColor(theme.floating, theme.base, theme.fg));
}

/** How much stronger (ratio of the two contrasts) body text is than dim text, so the hierarchy stays visible. */
const BODY_OVER_DIM = 1.5;

/**
 * --text and --text-dim for a theme that paints the whole app.
 * Surfaces are taken as opaque: an image or gradient behind the translucent ones can lower the real contrast.
 */
export function appTextColors(background: string, foreground: string, accent: string): { text: string; textDim: string } | null {
  const theme = parseTheme(background, foreground, accent);
  if (!theme) return null;
  const dim = round(readableColor(theme.page, theme.base, theme.fg));
  // Body text is also written on floating surfaces and hovered rows.
  const text = readableColor([...theme.page, ...theme.floating], theme.fg, theme.fg,
    color => contrast(round(color), dim) >= BODY_OVER_DIM);
  return { text: toCss(text), textDim: toCss(dim) };
}
