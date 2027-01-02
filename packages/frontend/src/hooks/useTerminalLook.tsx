import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { computeBackdrop, paletteToXterm, resolveProjectTheme, type BackdropRenderInfo, type XtermTheme } from '../themes/resolveLook';
import { useTerminalTheme } from './useTerminalTheme';

export interface TerminalLook {
  xtermTheme: XtermTheme;
  backdrop: BackdropRenderInfo;
  /** A project's own colors: the terminal paints its background itself, whatever the screen has behind it. */
  isProjectLook: boolean;
}

const ProjectLookContext = createContext<TerminalLook | null>(null);

/**
 * The theme's background under a transparent xterm, with its own color kept: xterm draws reversed text in the
 * background color made opaque, which for a transparent black would be black on a light theme too.
 */
function clearOf(color: string): string {
  return /^#[0-9a-f]{6}$/i.test(color) ? `${color}00` : 'rgba(0,0,0,0)';
}

/** The terminals inside wear the theme of this project, and nothing else on the screen does. */
export function ProjectTerminalLook({ projectId, children }: { projectId: number | null | undefined; children: ReactNode }) {
  const { store, imageObjectUrl } = useTerminalTheme();
  const theme = projectId == null ? null : resolveProjectTheme(store, String(projectId));
  // A preset is a new object at every call, so the look is kept by what it is made of.
  const palette = theme?.palette;
  const background = theme?.background;

  const look = useMemo<TerminalLook | null>(() => {
    if (!theme) return null;
    const xtermTheme = paletteToXterm(theme.palette, false);
    return {
      xtermTheme: theme.background.mode === 'none' ? xtermTheme : { ...xtermTheme, background: clearOf(theme.palette.background) },
      backdrop: computeBackdrop(theme, imageObjectUrl, 'terminal'),
      isProjectLook: true,
    };
  }, [palette, background, imageObjectUrl]);

  return <ProjectLookContext.Provider value={look}>{children}</ProjectLookContext.Provider>;
}

/** What a terminal is drawn with here: its project's look where one was given, else the screen's. */
export function useTerminalLook(): TerminalLook {
  const { xtermTheme, backdrop } = useTerminalTheme();
  return useContext(ProjectLookContext) ?? { xtermTheme, backdrop, isProjectLook: false };
}
