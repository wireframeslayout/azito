import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { useToast } from '../../hooks/useToast';
import { readFrameChoice, saveFrameChoice, type WorkspaceFrame } from './frameChoice';
import { getUnsavedWork } from './unsavedWork';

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
}

// Readers of `frame` alone work without a provider; switching does not.
const missingProvider = (): never => { throw new Error('FrameProvider is missing'); };
const Context = createContext<FrameContextValue>({ frame: 'current', destination: null, switchFrame: missingProvider, arrive: missingProvider });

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

  const switchFrame = useCallback(async (next: WorkspaceFrame, to?: FrameDestination): Promise<boolean> => {
    if (asking.current || next === frame) return false;
    const lost = getUnsavedWork();
    if (lost.length > 0) {
      asking.current = true;
      const ok = await confirm({
        title: t('frame.confirm.title'),
        message: t('frame.confirm.message', { names: lost.join(', ') }),
        confirmLabel: t('frame.confirm.confirm'),
        danger: true,
      }).finally(() => { asking.current = false; });
      if (!ok) return false;
    }
    setFrame(next);
    setDestination(to ?? null);
    if (!saveFrameChoice(next)) showToast(t('frame.saveFailed'), { error: true });
    return true;
  }, [frame, confirm, showToast, t]);

  const arrive = useCallback(() => setDestination(null), []);

  return <Context.Provider value={{ frame, destination, switchFrame, arrive }}>{children}</Context.Provider>;
}
