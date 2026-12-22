import { Icon } from './Icon';
import type { ContextMenuItem } from '../ContextMenu';

/** The inside of one menu row, shared by the pointer menu (ContextMenu) and the touch sheet (ActionSheet). */
export function MenuItemContent({ item }: { item: ContextMenuItem }) {
  return <>
    {item.icon && <span className="menu-item-icon">{item.icon}</span>}
    <span className="menu-item-label">{item.label}</span>
    {item.shortcut && <kbd className="menu-item-shortcut" aria-hidden="true">{item.shortcut}</kbd>}
    {item.selected && <span className="menu-item-check"><Icon name="check" size={14} /></span>}
  </>;
}
