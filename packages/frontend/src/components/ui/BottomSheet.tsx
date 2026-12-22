import { useHotkey, useOverlayStack } from '../../hooks/useHotkeys';
import { parseKeySpec } from '../../lib/hotkeys/keySpec';
import { useEffect, useRef, useState } from 'react';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  /** Accessible name of the dialog; the content shows its own heading. */
  label: string;
  children: React.ReactNode;
}

export function BottomSheet({ open, onClose, label, children }: BottomSheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  const { id, isTop } = useOverlayStack(open, ref);
  useHotkey({ action: 'local:overlay-close', spec: parseKeySpec('Escape'), scope: 'overlay', overlayId: id, handler: onClose }, open);
  const [shouldRender, setShouldRender] = useState(open);

  useEffect(() => {
    if (open) {
      setShouldRender(true);
      return;
    }
    const timer = window.setTimeout(() => setShouldRender(false), 250);
    return () => window.clearTimeout(timer);
  }, [open]);


  return (
    <>
      {open && (
        <div
          onClick={() => { if (isTop) onClose(); }}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.4)',
            zIndex: 129,
          }}
        />
      )}
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        inert={!open}
        className="floating-surface"
        style={{
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          background: 'var(--bg-elevated)',
          borderRadius: '16px 16px 0 0',
          boxShadow: '0 -8px 32px rgba(0, 0, 0, 0.5)',
          padding: 6,
          paddingBottom: 'calc(6px + var(--mobile-status-height))',
          zIndex: 130,
          maxHeight: '85vh',
          overflowY: 'auto',
          transform: open ? 'translateY(0)' : 'translateY(100%)',
          opacity: open ? 1 : 0,
          visibility: open ? 'visible' : 'hidden',
          pointerEvents: open ? 'auto' : 'none',
          transition: 'transform 0.25s ease, opacity 0.2s ease, visibility 0.25s ease',
        }}
      >
        {shouldRender ? children : null}
      </div>
    </>
  );
}
