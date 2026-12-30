import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { useClickOutside } from '../hooks/useClickOutside';
import { useCloseOnBack } from '../hooks/useCloseOnBack';
import { lastInputModality } from '../lib/inputModality';
import { MenuItemContent } from './ui/MenuItemContent';

export interface ContextMenuItem {
  /** Keeps the item its own button when others come or go. */
  key?: string;
  /** The `data-press` of the item, for a menu inside a list that checks its presses. */
  press?: string;
  label: string;
  icon?: string | ReactNode;
  danger?: boolean;
  selected?: boolean;
  /** `selected` is a switch of its own, not one of a group. */
  checkable?: boolean;
  disabled?: boolean;
  title?: string;
  separator?: boolean;
  /** The key that does the same thing without the menu, shown at the end of the row. */
  shortcut?: string;
  onClick: () => void;
}

export interface ContextMenuOptions {
  /** A heading over the items, for the eye: `label` is what names the menu. */
  header?: ReactNode;
  /** A line under the items, outside the scrolling part (what the menu is about). */
  footer?: ReactNode;
  /** Accessible name of the menu. */
  label?: string;
  /** The element that opened the menu: a press on it does not count as "outside", so the element itself can close the menu again. */
  anchor?: HTMLElement;
}

interface ContextMenuState extends ContextMenuOptions {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

const VIEWPORT_MARGIN = 8;
const ENTER_KEYS = ['Tab', 'ArrowDown', 'ArrowUp', 'Home', 'End'];

export function useContextMenu() {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);

  const showAt = useCallback((x: number, y: number, items: ContextMenuItem[], options: ContextMenuOptions = {}) => {
    setMenu({ x, y, items, ...options });
  }, []);

  const show = useCallback((e: React.MouseEvent, items: ContextMenuItem[], options: ContextMenuOptions = {}) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items, ...options });
  }, []);

  const hide = useCallback(() => setMenu(null), []);

  return { menu, show, showAt, hide };
}

/** Opened by touch, the menu leaves the focus where it is: taking it from a text field would close the on-screen keyboard. */
function shouldTakeFocus(): boolean {
  return lastInputModality() === 'keyboard' || typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches;
}

/** Keeps the measured menu inside the viewport, moving it back by as much as it would stick out. */
function placeInViewport(element: HTMLElement, x: number, y: number): void {
  const { width, height } = element.getBoundingClientRect();
  const left = Math.max(VIEWPORT_MARGIN, Math.min(x, window.innerWidth - width - VIEWPORT_MARGIN));
  const top = Math.max(VIEWPORT_MARGIN, Math.min(y, window.innerHeight - height - VIEWPORT_MARGIN));
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
}

function enabledItems(element: HTMLElement): HTMLButtonElement[] {
  return Array.from(element.querySelectorAll<HTMLButtonElement>('[data-menu-item]:not(:disabled)'));
}

function nextIndex(key: string, current: number, count: number): number | null {
  switch (key) {
    case 'ArrowDown': return (current + 1) % count;
    case 'ArrowUp': return current <= 0 ? count - 1 : current - 1;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

export default function ContextMenu({ menu, onClose }: { menu: ContextMenuState; onClose: () => void }) {
  const ref = useClickOutside<HTMLDivElement>(onClose, menu.anchor);
  const opener = useRef<HTMLElement | null>(null);
  const [takesFocus] = useState(shouldTakeFocus);

  useLayoutEffect(() => {
    if (ref.current) placeInViewport(ref.current, menu.x, menu.y);
  }, [ref, menu.x, menu.y, menu.items.length]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (element && takesFocus) enter(element, 'first');
  }, [ref, menu.x, menu.y, takesFocus]);

  // A menu opened by touch can still be entered from a keyboard: its first Tab or arrow key goes to the items.
  useEffect(() => {
    function handleKey(event: globalThis.KeyboardEvent) {
      const element = ref.current;
      if (!element || element.contains(document.activeElement) || !ENTER_KEYS.includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      enter(element, event.key === 'ArrowUp' || event.key === 'End' || event.shiftKey ? 'last' : 'first');
    }
    document.addEventListener('keydown', handleKey, true);
    return () => document.removeEventListener('keydown', handleKey, true);
  }, [ref]);

  useCloseOnBack(true, () => { restoreFocus(); onClose(); });

  function enter(element: HTMLElement, end: 'first' | 'last') {
    if (!element.contains(document.activeElement)) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (enabledItems(element).at(end === 'first' ? 0 : -1) ?? element).focus({ preventScroll: true });
  }

  /** Before the menu goes away and before an item acts, so a dialog the item opens returns the focus to the right place too. */
  function restoreFocus() {
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // The page behind (a list, a terminal, a dialog) must not act on the keys of the menu.
    event.stopPropagation();
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.nativeEvent.stopImmediatePropagation();
      restoreFocus();
      onClose();
      return;
    }
    const items = enabledItems(event.currentTarget);
    if (items.length === 0) return;
    const index = nextIndex(event.key, items.findIndex((item) => item === document.activeElement), items.length);
    if (index === null) return;
    event.preventDefault();
    items[index].focus();
  }

  return (
    <div ref={ref} role="menu" aria-label={menu.label} tabIndex={-1} className="context-menu floating-surface"
      onKeyDown={handleKeyDown} onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
      style={{ top: menu.y, left: menu.x }}>
      {menu.header && <div className="menu-header" aria-hidden="true">{menu.header}</div>}
      <div className="context-menu-items" role="none">
        {menu.items.map((item, i) => item.separator
          ? <div key={item.key ?? i} role="separator" className="menu-separator" />
          : (
            <button key={item.key ?? i} type="button" data-menu-item data-press={item.press}
              role={item.selected === undefined ? 'menuitem' : item.checkable ? 'menuitemcheckbox' : 'menuitemradio'}
              aria-checked={item.selected}
              tabIndex={-1}
              disabled={item.disabled}
              title={item.title}
              onMouseEnter={takesFocus ? (event) => event.currentTarget.focus({ preventScroll: true }) : undefined}
              onClick={() => { restoreFocus(); item.onClick(); onClose(); }}
              className={`menu-item row-hover${item.selected ? ' row-selected' : ''}${item.danger ? ' is-danger' : ''}`}
            >
              <MenuItemContent item={item} />
            </button>
          ))}
      </div>
      {menu.footer && <div className="menu-footer">{menu.footer}</div>}
    </div>
  );
}
