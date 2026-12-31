import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useCloseOnBack } from '../../hooks/useCloseOnBack';
import { useHeldStill } from '../../hooks/useHeldStill';
import { useHotkey, useOverlayStack } from '../../hooks/useHotkeys';
import { parseKeySpec } from '../../lib/hotkeys/keySpec';
import { shouldCloseOnKey } from '../modalEscape';
import { cycleFocus } from './overlayLogic';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  /** Accessible name of the dialog; the content shows its own heading. */
  label: string;
  /** What takes the focus on opening; by default the sheet itself. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /**
   * From a press until its click the sheet keeps the height it has: a sheet grows upwards, and what grows in it would move
   * the button under the finger.
   */
  holdsHeightWhilePressed?: boolean;
  /** Its caller keeps it in the history itself, so "back" is not given an entry for it. */
  hasOwnHistory?: boolean;
  children: ReactNode;
}

/**
 * Takes the focus while open, keeps Tab inside, and gives the focus back to where it was.
 *
 * It gives it back in the cleanup of the closing render, before the effects of what that render opened: a name field or
 * the next sheet then takes the focus from the right place, and keeps it. Under another sheet the opener is still inert
 * at that moment; `returning` holds it until it can be focused.
 */
function useSheetFocus(open: boolean, isTop: boolean, ref: RefObject<HTMLDivElement | null>, initialFocusRef?: RefObject<HTMLElement | null>) {
  const returning = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const sheet = ref.current;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    returning.current = null;
    (initialFocusRef?.current ?? sheet)?.focus({ preventScroll: true });
    return () => {
      const current = document.activeElement;
      if (current && current !== document.body && !sheet?.contains(current)) return;
      opener?.focus({ preventScroll: true });
      if (opener?.isConnected && document.activeElement !== opener) returning.current = opener;
    };
  }, [open, ref, initialFocusRef]);

  useEffect(() => {
    const opener = returning.current;
    if (open || !opener) return;
    if (document.activeElement === document.body) opener.focus({ preventScroll: true });
    if (!opener.isConnected || document.activeElement !== document.body) returning.current = null;
  });

  useEffect(() => {
    if (!open || !isTop) return;
    const trap = (event: KeyboardEvent) => { if (ref.current) cycleFocus(event, ref.current); };
    document.addEventListener('keydown', trap);
    return () => document.removeEventListener('keydown', trap);
  }, [open, isTop, ref]);
}

/** Drawn in the application's root and not where it is used: a sheet opened from a sheet covers the screen, not its parent. */
export function BottomSheet({ open, onClose, label, initialFocusRef, holdsHeightWhilePressed, hasOwnHistory, children }: BottomSheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  const { id, isTop, depth } = useOverlayStack(open, ref);
  // The order in the page is the order of mounting, not of opening (a closed inner sheet can come before its parent).
  const layer = { '--sheet-depth': depth } as CSSProperties;
  const { pressed, handlers } = useHeldStill();
  const [pressedHeight, setPressedHeight] = useState(0);
  const hold = holdsHeightWhilePressed ? {
    onPointerDownCapture: () => {
      setPressedHeight(ref.current!.getBoundingClientRect().height);
      handlers.onPointerDownCapture();
    },
    onWheel: handlers.onWheel,
  } : {};
  useHotkey({ action: 'local:overlay-close', spec: parseKeySpec('Escape'), scope: 'overlay', overlayId: id, handler: (event) => { if (shouldCloseOnKey(event)) onClose(); } }, open);
  useSheetFocus(open, isTop, ref, initialFocusRef);
  useCloseOnBack(open && !hasOwnHistory, onClose);
  const [shouldRender, setShouldRender] = useState(open);

  useEffect(() => {
    if (open) {
      setShouldRender(true);
      return;
    }
    const timer = window.setTimeout(() => setShouldRender(false), 250);
    return () => window.clearTimeout(timer);
  }, [open]);

  return createPortal(
    <>
      {open && <div className="bottom-sheet-backdrop" style={layer} onClick={() => { if (isTop) onClose(); }} />}
      <div ref={ref} role="dialog" aria-modal="true" aria-label={label} inert={!open} tabIndex={-1} {...hold}
        style={pressed ? { ...layer, height: pressedHeight } : layer}
        className={`bottom-sheet floating-surface${open ? ' is-open' : ''}`}>
        {open || shouldRender ? children : null}
      </div>
    </>,
    document.getElementById('root') ?? document.body,
  );
}
