import { useCallback, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { isGlobalPagePath, paths, projectIdOfPath } from '../../paths';
import { ACTIVE_PROJECT_KEY } from '../../pages/workspace/types';
import { saveCurrentProject, useFrame } from './FrameProvider';

/** The current screen's project: the one this tab showed, else (reloaded in the new screen) the saved one. */
export function useReadCurrentProjectId(): () => string | null {
  const { shownProject } = useFrame();
  return useCallback(() => shownProject.current ?? localStorage.getItem(ACTIVE_PROJECT_KEY), [shownProject]);
}

/**
 * Follows the project the current screen shows. It saves it only when the URL changes it: one it was opened with is
 * held by the screen alone and would go with it, so it is saved as that screen is left.
 */
export function useKeepCurrentProject(isShown: boolean, pathname: string): void {
  const { shownProject } = useFrame();
  if (isShown) {
    // Without one in the URL, the screen opens with the saved one.
    const id = projectIdOfPath(pathname) ?? shownProject.current ?? localStorage.getItem(ACTIVE_PROJECT_KEY);
    shownProject.current = id ?? undefined;
  }
  useEffect(() => {
    if (!isShown && shownProject.current) saveCurrentProject(shownProject.current);
  }, [isShown, shownProject]);
}

/**
 * Back to the current screen. A URL of the workspace seen in the new screen may name the new screen's project, so the
 * current one is taken back to its own; a global page stays open.
 */
export function useReturnToCurrentFrame(): () => void {
  const { switchFrame } = useFrame();
  const { pathname } = useLocation();
  const readCurrentProjectId = useReadCurrentProjectId();
  return useCallback(() => {
    const onWorkspace = !isGlobalPagePath(pathname);
    const projectId = readCurrentProjectId();
    void switchFrame('current', onWorkspace ? { to: projectId ? paths.workspace(projectId) : paths.root() } : undefined);
  }, [switchFrame, pathname, readCurrentProjectId]);
}
