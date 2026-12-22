import { useRef, useState } from 'react';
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
}

/** A button that opens a menu of the given items under itself; pressing it again closes the menu. */
export function MenuButton({ label, items, children, className, disabled, asSheet = false }: MenuButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const { menu, showAt, hide } = useContextMenu();
  const [sheetOpen, setSheetOpen] = useState(false);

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
      aria-haspopup="menu" aria-expanded={menu !== null || sheetOpen} onClick={toggle}>{children}</button>
    {menu && <ContextMenu menu={{ ...menu, items }} onClose={hide} />}
    {asSheet && <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={label} items={items} />}
  </>;
}
