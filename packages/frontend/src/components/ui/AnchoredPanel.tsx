import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useHotkey, useOverlayStack } from '../../hooks/useHotkeys';
import { useIsMobile } from '../../hooks/useIsMobile';
import { parseKeySpec } from '../../lib/hotkeys/keySpec';
import { shouldCloseOnKey } from '../modalEscape';
import { BottomSheet } from './BottomSheet';
import { cycleFocus } from './overlayLogic';

const EDGE = 8;

interface AnchoredPanelProps {
  /** The button the panel hangs under. A press on it is not "outside"; closing gives the focus back to it. */
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  /** Accessible name of the dialog. */
  label: string;
  width: number;
  /** Look of the panel (not of the sheet, which has its own). */
  className: string;
  bodyClassName: string;
  /** What takes the focus on opening. */
  initialFocus: (body: HTMLElement) => HTMLElement | null | undefined;
  children: ReactNode;
}

/** Under the button, inside the window; narrower where the window is. */
function panelPlace(anchor: HTMLElement, maxWidth: number): CSSProperties {
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(maxWidth, window.innerWidth - EDGE * 2);
  const left = Math.max(EDGE, Math.min(rect.right - width, window.innerWidth - width - EDGE));
  const top = rect.bottom + 4;
  return { top, left, width, maxHeight: window.innerHeight - top - EDGE };
}

/** A panel under a button, or a sheet on a phone. Tab stays inside; Escape, a press outside and a resize close it. */
export function AnchoredPanel({ anchorRef, open, onClose, label, width, className, bodyClassName, initialFocus, children }: AnchoredPanelProps) {
  const mobile = useIsMobile();
  const panelOpen = open && !mobile;
  const body = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { id, isTop } = useOverlayStack(panelOpen, panel);
  const [place, setPlace] = useState<CSSProperties | null>(null);
  // Measured once when it opens: the button may change its width while the panel is open.
  if (panelOpen && !place && anchorRef.current) setPlace(panelPlace(anchorRef.current, width));
  if (!panelOpen && place) setPlace(null);

  const dismiss = () => {
    onClose();
    anchorRef.current?.focus({ preventScroll: true });
  };
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  useHotkey({ action: 'local:overlay-close', spec: parseKeySpec('Escape'), scope: 'overlay', overlayId: id, handler: (event) => { if (shouldCloseOnKey(event)) dismiss(); } }, panelOpen);

  useEffect(() => {
    if (open && body.current) initialFocus(body.current)?.focus();
    // Only on opening: what the panel shows may change while it is open.
  }, [open]);

  useEffect(() => {
    if (!panelOpen || !isTop) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !anchorRef.current?.contains(target)) dismissRef.current();
    };
    const trap = (event: KeyboardEvent) => { if (panel.current) cycleFocus(event, panel.current); };
    const resized = () => dismissRef.current();
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', trap);
    window.addEventListener('resize', resized);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', trap);
      window.removeEventListener('resize', resized);
    };
  }, [panelOpen, isTop, anchorRef]);

  const content = <div ref={body} className={bodyClassName}>{children}</div>;
  if (mobile) return <BottomSheet open={open} onClose={dismiss} label={label}>{content}</BottomSheet>;
  if (!open || !place) return null;
  return createPortal(
    <div ref={panel} className={`${className} floating-surface`} role="dialog" aria-label={label} style={place}>{content}</div>,
    document.getElementById('root') ?? document.body,
  );
}
