import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import ContextMenu, { useContextMenu, type ContextMenuItem } from '../ContextMenu';
import { ActionSheet } from './ActionSheet';

interface MenuButtonProps {
  /** Accessible name and tooltip of the button, and the name of its menu. */
  label: string;
  items: ContextMenuItem[];
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  /** Opens a sheet instead of a menu at the button. */
  asSheet?: boolean;
  /** Told when the menu opens and closes, so that what it stands on can hold still. */
  onOpenChange?: (open: boolean) => void;
}

/** A button that opens a menu of the given items under itself; pressing it again closes the menu. */
export function MenuButton({ label, items, children, className, disabled, asSheet = false, onOpenChange }: MenuButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const { menu, showAt, hide } = useContextMenu();
  const [sheetOpen, setSheetOpen] = useState(false);
  const open = menu !== null || sheetOpen;
  useEffect(() => {
    if (!open) return;
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
    // The callback is made anew at every render; opening and closing is what changes.
  }, [open]);

  function toggle() {
    if (asSheet) { setSheetOpen(true); return; }
    if (menu) { hide(); return; }
    const button = ref.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    showAt(rect.left, rect.bottom + 4, items, { label, anchor: button });
  }

  return <>
    <button ref={ref} type="button" className={className} disabled={disabled} title={label} aria-label={label}
      aria-haspopup="menu" aria-expanded={open} onClick={toggle}>{children}</button>
    {menu && <ContextMenu menu={{ ...menu, items }} onClose={hide} />}
    {asSheet && <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={label} items={items} />}
  </>;
}
