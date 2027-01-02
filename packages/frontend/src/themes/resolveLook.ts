import type { TerminalPalette, TerminalThemeStore, ThemeDefinition } from './types';
import { findPreset } from './presets';
import { buildGradientCss, buildOverlayCss } from './gradients';

export interface BackdropRenderInfo {
  scope: 'terminal' | 'app';
  mode: 'none' | 'gradient' | 'image';
  baseCss: string;
  imageUrl: string | null;
  imageOpacity: number;
  imageBlur: boolean;
  blurIntensity: number;
  overlayCss: string;
}

export interface XtermTheme {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent?: string;
  selectionBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

/** The theme assigned to a project; null when none is, or the assigned one no longer exists. */
export function resolveProjectTheme(store: TerminalThemeStore, projectId: string): ThemeDefinition | null {
  const overrideId = store.projectOverrides[projectId];
  if (!overrideId) return null;
  const custom = store.customThemes[overrideId];
  if (custom) return custom;
  const preset = findPreset(overrideId);
  return preset ? { name: preset.name, palette: preset.palette, background: preset.background, uiBorder: preset.uiBorder } : null;
}

export function resolveTheme(store: TerminalThemeStore, activeProjectId: string | null): ThemeDefinition {
  return (activeProjectId ? resolveProjectTheme(store, activeProjectId) : null) ?? store.global;
}

export function paletteToXterm(palette: TerminalPalette, hasBackdrop: boolean): XtermTheme {
  return {
    ...palette,
    background: hasBackdrop ? 'rgba(0,0,0,0)' : palette.background,
  };
}

// scope はテーマ定義ではなくグローバルなレイアウト設定（プロジェクト別テーマの背景定義に潰されない）
export function computeBackdrop(theme: ThemeDefinition, imageObjectUrl: string | null, scope: 'terminal' | 'app'): BackdropRenderInfo {
  const bg = theme.background;
  const palette = theme.palette;

  let baseCss = palette.background;
  if (bg.mode === 'gradient' && bg.gradient) {
    baseCss = buildGradientCss(bg.gradient, palette.background);
  }

  let imageUrl: string | null = null;
  if (bg.mode === 'image') {
    if (bg.imageSource?.kind === 'url') {
      imageUrl = bg.imageSource.url;
    } else if (bg.imageSource?.kind === 'stored') {
      imageUrl = imageObjectUrl;
    }
  }

  const overlayCss = bg.mode === 'image' && bg.overlay.kind !== 'none'
    ? buildOverlayCss(bg.overlay.kind, bg.overlay.intensity, bg.overlay.color)
    : '';

  return {
    scope,
    mode: bg.mode,
    baseCss,
    imageUrl,
    imageOpacity: bg.imageOpacity,
    imageBlur: bg.overlay.kind === 'blur',
    blurIntensity: bg.overlay.intensity,
    overlayCss,
  };
}
