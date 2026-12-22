import type { ReactNode } from 'react';
import type { ContextMenuItem } from '../ContextMenu';
import { BottomSheet } from './BottomSheet';
import { MenuItemContent } from './MenuItemContent';

interface ActionSheetProps {
  open: boolean;
  onClose: () => void;
  /** What the actions are about; also the accessible name of the sheet. */
  title: string;
  icon?: ReactNode;
  /** A second, dim line under the title. */
  description?: ReactNode;
  items: ContextMenuItem[];
}

/** The touch form of ContextMenu: the same items, in a sheet with rows large enough to tap. */
export function ActionSheet({ open, onClose, title, icon, description, items }: ActionSheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} label={title}>
      <span className="action-sheet-grip" aria-hidden="true" />
      <div className="action-sheet-header">
        {icon && <span className="menu-item-icon">{icon}</span>}
        <div>
          <div className="action-sheet-title">{title}</div>
          {description && <div className="action-sheet-description">{description}</div>}
        </div>
      </div>
      {items.map((item, i) => item.separator
        ? <div key={i} role="separator" className="menu-separator" />
        : (
          <button key={i} type="button" disabled={item.disabled} aria-pressed={item.selected}
            className={`menu-item is-touch row-hover${item.selected ? ' row-selected' : ''}${item.danger ? ' is-danger' : ''}`}
            onClick={() => { onClose(); item.onClick(); }}>
            <MenuItemContent item={{ ...item, shortcut: undefined }} />
          </button>
        ))}
    </BottomSheet>
  );
}
