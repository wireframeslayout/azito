import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { useToast } from '../../hooks/useToast';
import { ACTIVE_PROJECT_KEY } from '../../pages/workspace/types';
import { setNewScreenWording } from '../../i18n/newScreenWording';
import { readFrameChoice, saveFrameChoice, type WorkspaceFrame } from './frameChoice';
import { getUnsavedWork, listNames } from './unsavedWork';

/** Gives the current screen its project. */
export function saveCurrentProject(projectId: string): void {
  try {
    localStorage.setItem(ACTIVE_PROJECT_KEY, projectId);
  } catch {
    // The browser cannot save: said when the frame was switched.
  }
}

/** Where the current screen is to go once it has taken over. */
export interface FrameDestination {
  to: string;
  state?: unknown;
}

interface FrameContextValue {
  frame: WorkspaceFrame;
  /** Set until the current screen has been taken to it. */
  destination: FrameDestination | null;
  /** True when the frame was replaced; false when it already was that one, or the person kept what they had. */
  switchFrame: (next: WorkspaceFrame, destination?: FrameDestination) => Promise<boolean>;
  arrive: () => void;
  /** The project the current screen showed in this tab of the browser; the saved one is shared by all of them. */
  shownProject: MutableRefObject<string | undefined>;
}

// Readers of `frame` alone work without a provider; switching does not.
const missingProvider = (): never => { throw new Error('FrameProvider is missing'); };
const Context = createContext<FrameContextValue>({ frame: 'current', destination: null, switchFrame: missingProvider, arrive: missingProvider, shownProject: { current: undefined } });

export function useFrame(): FrameContextValue {
  return useContext(Context);
}

export function FrameProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation('workspace');
  const confirm = useConfirm();
  const { showToast } = useToast();
  const [frame, setFrame] = useState(readFrameChoice);
  const [destination, setDestination] = useState<FrameDestination | null>(null);
  const asking = useRef(false);
  const shownProject = useRef<string>(undefined);

  // The words go with the frame that is drawn, and only this value says which: nothing of it is drawn before the
  // words fit, and they are taken off with it.
  const [worded, setWorded] = useState(false);
  useLayoutEffect(() => {
    setNewScreenWording(frame === 'next');
    setWorded(true);
  }, [frame]);
  useLayoutEffect(() => () => setNewScreenWording(false), []);

  // On <html>: the styles of the new screen reach its menus, sheets and bars, which are drawn outside the frame.
  useLayoutEffect(() => {
    document.documentElement.dataset.frame = frame;
    return () => { delete document.documentElement.dataset.frame; };
  }, [frame]);

  const switchFrame = useCallback(async (next: WorkspaceFrame, to?: FrameDestination): Promise<boolean> => {
    if (asking.current || next === frame) return false;
    const lost = getUnsavedWork();
    if (lost.length > 0) {
      asking.current = true;
      const ok = await confirm({
        title: t('frame.confirm.title'),
        message: t('frame.confirm.message', { names: listNames(lost, t) }),
        confirmLabel: t('frame.confirm.confirm'),
        danger: true,
      }).finally(() => { asking.current = false; });
      if (!ok) return false;
    }
    // Before the current screen is drawn: it reads the saved project, which another tab may have changed.
    if (next === 'current' && shownProject.current) saveCurrentProject(shownProject.current);
    // Before the other screen is drawn, and while the open parts listen.
    setNewScreenWording(next === 'next');
    setFrame(next);
    setDestination(to ?? null);
    if (!saveFrameChoice(next)) showToast(t('frame.saveFailed'), { error: true });
    return true;
  }, [frame, confirm, showToast, t]);

  const arrive = useCallback(() => setDestination(null), []);

  if (!worded) return null;
  return <Context.Provider value={{ frame, destination, switchFrame, arrive, shownProject }}>{children}</Context.Provider>;
}
