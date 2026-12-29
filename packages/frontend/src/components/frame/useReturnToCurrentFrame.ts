import { useCallback, useEffect, useRef } from 'react';
import { matchPath, useLocation } from 'react-router-dom';
import { isGlobalPagePath, matchWorkspacePath, paths } from '../../paths';
import { ACTIVE_PROJECT_KEY } from '../../pages/workspace/types';
import { useFrame } from './FrameProvider';

/** The project the current screen remembers. */
export function readCurrentProjectId(): string | null {
  return localStorage.getItem(ACTIVE_PROJECT_KEY);
}

/**
 * The current screen saves its project only when the URL changes it: one it was opened with is held by the screen alone
 * and would go with it. It is saved as that screen is left.
 */
export function useKeepCurrentProject(isCurrent: boolean, pathname: string): void {
  const shown = useRef<string>(undefined);
  if (isCurrent && !isGlobalPagePath(pathname)) {
    const id = matchWorkspacePath(pathname)?.id ?? matchPath('/projects/:id', pathname)?.params.id;
    if (id) shown.current = id;
  }
  useEffect(() => {
    if (isCurrent || !shown.current) return;
    try {
      localStorage.setItem(ACTIVE_PROJECT_KEY, shown.current);
    } catch {
      // The browser cannot save: said when the frame was switched.
    }
  }, [isCurrent]);
}

/**
 * Back to the current screen. A workspace URL seen in the new screen names the new screen's project, so the current
 * one is taken back to its own; a global page stays open.
 */
export function useReturnToCurrentFrame(): () => void {
  const { switchFrame } = useFrame();
  const { pathname } = useLocation();
  return useCallback(() => {
    const onWorkspace = pathname === '/' || matchWorkspacePath(pathname) !== null;
    const stored = readCurrentProjectId();
    void switchFrame('current', onWorkspace ? { to: stored ? paths.workspace(stored) : paths.root() } : undefined);
  }, [switchFrame, pathname]);
}
